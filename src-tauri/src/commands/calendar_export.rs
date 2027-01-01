use crate::errors::CommandError;
use std::path::PathBuf;
use tauri::ipc::Response;

/// Traditional Chinese fonts lack many Simplified glyphs, so `simplified` puts
/// Simplified Chinese fonts first and keeps the others as fallbacks.
fn system_font_candidates(simplified: bool) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    #[cfg(target_os = "macos")]
    let _ = simplified; // The macOS collections below cover both scripts.

    #[cfg(target_os = "windows")]
    {
        let fonts =
            PathBuf::from(std::env::var_os("WINDIR").unwrap_or_else(|| "C:\\Windows".into()))
                .join("Fonts");
        if simplified {
            for name in [
                "NotoSansSC-VF.ttf",
                "msyh.ttc",
                "Deng.ttf",
                "simhei.ttf",
                "simsun.ttc",
            ] {
                candidates.push(fonts.join(name));
            }
        }
        for name in [
            "NotoSansTC-VF.ttf",
            "NotoSansHK-VF.ttf",
            "msjh.ttc",
            "msjhl.ttc",
            "kaiu.ttf",
            "mingliu.ttc",
            "simsunb.ttf",
            "SimsunExtG.ttf",
        ] {
            candidates.push(fonts.join(name));
        }
    }

    #[cfg(target_os = "macos")]
    {
        // Recent macOS versions keep PingFang in downloadable assets instead.
        for path in [
            "/System/Library/Fonts/PingFang.ttc",
            "/System/Library/Fonts/STHeiti Medium.ttc",
            "/System/Library/Fonts/Hiragino Sans GB.ttc",
            "/System/Library/Fonts/Supplemental/Songti.ttc",
            "/Library/Fonts/Arial Unicode.ttf",
        ] {
            candidates.push(PathBuf::from(path));
        }
    }

    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    {
        if simplified {
            candidates.push(PathBuf::from(
                "/usr/share/fonts/opentype/noto/NotoSansCJKsc-Regular.otf",
            ));
        }
        for path in [
            "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
            "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
            "/usr/share/fonts/opentype/noto/NotoSansCJKtc-Regular.otf",
            "/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf",
            "/usr/share/fonts/truetype/unifont/unifont.ttf",
        ] {
            candidates.push(PathBuf::from(path));
        }
    }

    candidates
}

#[tauri::command]
pub fn get_calendar_pdf_font(simplified: bool) -> Result<Response, CommandError> {
    for path in system_font_candidates(simplified) {
        if !path.is_file() {
            continue;
        }
        return std::fs::read(&path)
            .map(Response::new)
            .map_err(CommandError::internal);
    }

    Err(CommandError::CalendarFontNotFound)
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::system_font_candidates;

    #[test]
    fn simplified_chinese_prefers_its_own_fonts_and_keeps_the_fallbacks() {
        let traditional = system_font_candidates(false);
        let simplified = system_font_candidates(true);
        assert!(traditional[0].ends_with("NotoSansTC-VF.ttf"));
        assert!(simplified[0].ends_with("NotoSansSC-VF.ttf"));
        assert!(simplified.ends_with(&traditional));
    }
}
