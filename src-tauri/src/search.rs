use nucleo_matcher::{
    chars,
    pattern::{Atom, AtomKind, CaseMatching, Normalization},
    Config, Matcher, Utf32Str,
};
use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap};

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct SearchOptions {
    pub candidate_limit: usize,
    pub result_limit: usize,
    pub rrf_k: u32,
}

impl Default for SearchOptions {
    fn default() -> Self {
        // ponytail: bounded recall; raise these limits if boards need more than 1,000 search hits.
        Self {
            candidate_limit: 1000,
            result_limit: 1000,
            rrf_k: 60,
        }
    }
}

impl SearchOptions {
    pub fn valid(self) -> bool {
        (1..=10_000).contains(&self.candidate_limit)
            && (1..=10_000).contains(&self.result_limit)
            && (1..=10_000).contains(&self.rrf_k)
    }
}

/// Whether `text` contains a query already lowercased with `to_lowercase`,
/// ignoring case beyond ASCII.
pub fn contains_folded(text: &str, lowercase_query: &str) -> bool {
    text.to_lowercase().contains(lowercase_query)
}

/// Groups titles equal to or starting with the query, compared as Nucleo
/// compares them: simple case folding, and with an ASCII-only-normalizable
/// query (`Normalization::Smart`), titles without their diacritics.
pub fn title_priority(title: &str, lowercase_query: &str) -> u8 {
    let query: String = lowercase_query.chars().map(chars::to_lower_case).collect();
    let normalize = query.chars().all(|c| chars::normalize(c) == c);
    let title: String = title
        .chars()
        .map(|c| chars::to_lower_case(if normalize { chars::normalize(c) } else { c }))
        .collect();
    let lowercase_query = query.as_str();
    if title == lowercase_query {
        2
    } else if title.starts_with(lowercase_query) {
        1
    } else {
        0
    }
}

pub struct FuzzySearch {
    atom: Atom,
    matcher: Matcher,
    buffer: Vec<char>,
    query: String,
    limit: usize,
    // The smallest score (and largest ID on ties) stays at the root.
    best: BinaryHeap<Reverse<(u16, Reverse<i64>, u8)>>,
}

impl FuzzySearch {
    pub fn new(query: &str, limit: usize) -> Self {
        Self {
            atom: Atom::new(
                query,
                CaseMatching::Ignore,
                Normalization::Smart,
                AtomKind::Fuzzy,
                false,
            ),
            matcher: Matcher::new(Config::DEFAULT),
            buffer: Vec::new(),
            query: query.to_lowercase(),
            limit,
            best: BinaryHeap::new(),
        }
    }

    pub fn push(&mut self, id: i64, title: &str) {
        if let Some(score) = self
            .atom
            .score(Utf32Str::new(title, &mut self.buffer), &mut self.matcher)
        {
            let candidate = Reverse((score, Reverse(id), title_priority(title, &self.query)));
            if self.best.len() < self.limit {
                self.best.push(candidate);
            } else if self.best.peek().is_some_and(|worst| candidate < *worst) {
                self.best.pop();
                self.best.push(candidate);
            }
        }
    }

    pub fn finish(self) -> Vec<(i64, u8)> {
        self.best
            .into_sorted_vec()
            .into_iter()
            .map(|Reverse((_, Reverse(id), priority))| (id, priority))
            .collect()
    }
}

pub fn fuse(fts: &[(i64, u8)], fuzzy: &[(i64, u8)], options: SearchOptions) -> Vec<i64> {
    let mut scores = HashMap::<i64, (u8, f64)>::new();
    for ranking in [fts, fuzzy] {
        for (index, &(id, priority)) in ranking.iter().enumerate() {
            let entry = scores.entry(id).or_default();
            entry.0 = entry.0.max(priority);
            entry.1 += 1.0 / (f64::from(options.rrf_k) + (index + 1) as f64);
        }
    }
    let mut ranked: Vec<_> = scores.into_iter().collect();
    ranked.sort_unstable_by(|(a_id, a), (b_id, b)| {
        b.0.cmp(&a.0)
            .then_with(|| b.1.total_cmp(&a.1))
            .then_with(|| a_id.cmp(b_id))
    });
    ranked
        .into_iter()
        .take(options.result_limit)
        .map(|(id, _)| id)
        .collect()
}

/// Characters kept around a match in an excerpt.
const EXCERPT_BEFORE: usize = 24;
const EXCERPT_LENGTH: usize = 80;

// One folded char per source char keeps match positions aligned with the text.
fn fold_char(c: char) -> char {
    let mut lower = c.to_lowercase();
    match (lower.next(), lower.next()) {
        (Some(folded), None) => folded,
        _ => c,
    }
}

fn fold(text: &str) -> Vec<char> {
    text.chars().map(fold_char).collect()
}

fn find_folded(haystack: &[char], needle: &[char]) -> Option<usize> {
    if needle.is_empty() || needle.len() > haystack.len() {
        return None;
    }
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

/// Text around the first literal, case-insensitive match of `query` outside
/// the title: description, then checklist items, then labels. `None` when the
/// title shows the match itself or no field contains it literally, as with
/// fuzzy title matches or FTS phrases that span fields.
pub fn task_excerpt(task: &crate::models::Task, query: &str) -> Option<String> {
    let needle = fold(query.trim());
    if needle.is_empty() || find_folded(&fold(&task.title), &needle).is_some() {
        return None;
    }
    let fields = std::iter::once(task.description.as_str())
        .chain(task.items.iter().map(|item| item.text.as_str()))
        .chain(task.labels.iter().map(String::as_str));
    for field in fields {
        let text: Vec<char> = field
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .collect();
        let folded: Vec<char> = text.iter().copied().map(fold_char).collect();
        let Some(position) = find_folded(&folded, &needle) else {
            continue;
        };
        let start = position.saturating_sub(EXCERPT_BEFORE);
        let end = (start + EXCERPT_LENGTH)
            .max(position + needle.len())
            .min(text.len());
        let mut excerpt = String::new();
        if start > 0 {
            excerpt.push('…');
        }
        excerpt.extend(&text[start..end]);
        if end < text.len() {
            excerpt.push('…');
        }
        return Some(excerpt);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn excerpts_show_matches_outside_the_title() {
        use crate::models::{Task, TaskItem};
        let task = Task {
            title: "Quarterly report".into(),
            description: format!(
                "{}\n\nSend the DRAFT to 臺北 office 🚀 today",
                "x ".repeat(40)
            ),
            items: vec![TaskItem {
                id: "1".into(),
                text: "Book room".into(),
                completed: false,
            }],
            labels: vec!["team:ops".into()],
            ..Task::default()
        };
        // Title matches need no excerpt.
        assert_eq!(task_excerpt(&task, "report"), None);
        assert_eq!(task_excerpt(&task, "  "), None);
        assert_eq!(task_excerpt(&task, "missing"), None);
        let excerpt = task_excerpt(&task, "draft to 臺北").unwrap();
        assert!(excerpt.starts_with('…'));
        assert!(excerpt.contains("DRAFT to 臺北 office 🚀 today"));
        assert!(!excerpt.contains('\n'));
        assert_eq!(task_excerpt(&task, "ROOM").as_deref(), Some("Book room"));
        assert_eq!(task_excerpt(&task, "ops").as_deref(), Some("team:ops"));
        // Folding that changes length (İ) keeps positions on char boundaries.
        let task = Task {
            description: "İİİ match".into(),
            ..Task::default()
        };
        assert_eq!(task_excerpt(&task, "match").as_deref(), Some("İİİ match"));
    }

    #[test]
    fn fusion_keeps_single_engine_hits_and_prioritizes_exact_then_prefix() {
        let options = SearchOptions::default();
        assert_eq!(
            fuse(
                &[(4, 0), (2, 0)],
                &[(3, 2), (5, 1), (2, 0), (1, 0)],
                options
            ),
            vec![3, 5, 2, 4, 1]
        );
        assert_eq!(
            fuse(&[(2, 0), (1, 0)], &[(1, 0), (2, 0)], options),
            vec![1, 2]
        );
    }

    #[test]
    fn fuzzy_handles_unicode_literal_queries_and_top_k() {
        for (query, title) in [
            ("wRn", "Write Release Notes"),
            ("臺報", "臺灣工作報告"),
            ("臺R", "臺灣 Release"),
            ("🚀報", "🚀 工作報告"),
            ("^a", "^alpha"),
        ] {
            let mut search = FuzzySearch::new(query, 2);
            search.push(1, title);
            assert_eq!(search.finish().len(), 1, "{query}");
        }
        let mut search = FuzzySearch::new("alpha", 2);
        for (id, title) in [
            (4, "a long phrase"),
            (3, "Alpha beta"),
            (2, "Alpha"),
            (1, "Alpha"),
        ] {
            search.push(id, title);
        }
        assert_eq!(search.finish(), vec![(1, 2), (2, 2)]);
    }

    #[test]
    fn title_groups_fold_case_and_accents_like_the_fuzzy_matcher() {
        assert_eq!(title_priority("Résumé", "resume"), 2);
        assert_eq!(title_priority("ÜBERSICHT", "über"), 1);
        assert_eq!(title_priority("Ubersicht", "über"), 0);
        assert_eq!(title_priority("會議紀錄", "會議"), 1);
        assert_eq!(title_priority("Plan", "résumé"), 0);
    }

    #[test]
    fn options_are_bounded_and_partial_configuration_preserves_defaults() {
        let options: SearchOptions = serde_json::from_str(r#"{"result_limit":1}"#).unwrap();
        assert_eq!(options.candidate_limit, 1000);
        assert_eq!(options.rrf_k, 60);
        assert!(options.valid());
        assert!(!SearchOptions {
            candidate_limit: 0,
            ..options
        }
        .valid());
        assert!(!SearchOptions {
            result_limit: 10_001,
            ..options
        }
        .valid());
        assert!(!SearchOptions {
            rrf_k: 0,
            ..options
        }
        .valid());
        assert_eq!(fuse(&[(1, 0), (2, 0)], &[], options), vec![1]);
    }
}
