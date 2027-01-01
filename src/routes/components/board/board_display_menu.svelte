<script lang="ts">
  import SlidersHorizontalIcon from "@lucide/svelte/icons/sliders-horizontal";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as DropdownMenu from "#lib/components/ui/dropdown-menu/index.js";
  import { m } from "#lib/paraglide/messages.js";
  import "#lib/i18n/locale.svelte.js";
  import {
    CARD_CHECKLIST_LIMITS,
    CARD_FIELDS,
    CARD_TITLE_LINES,
    view_preferences,
    type CardChecklistLimit,
    type CardDescriptionHeight,
    type CardField,
    type CardTitleLines,
    type ColumnGap,
    type Density,
    type ViewPreferences,
  } from "../../view-preferences.svelte";

  // Each list shows its options in this order.
  const gap_labels: Record<ColumnGap, () => string> = {
    narrow: m.view_column_gap_narrow,
    default: m.view_option_default,
    wide: m.view_column_gap_wide,
  };
  const density_labels: Record<Density, () => string> = {
    compact: m.view_card_density_compact,
    default: m.view_option_default,
    comfortable: m.view_card_density_comfortable,
  };
  const title_line_count = (count: number) => () =>
    m.view_card_title_lines_count({ count });
  const title_labels: Record<CardTitleLines, () => string> = {
    one: title_line_count(CARD_TITLE_LINES.one),
    two: title_line_count(CARD_TITLE_LINES.two),
    three: title_line_count(CARD_TITLE_LINES.three),
    all: m.view_card_title_lines_all,
  };
  const checklist_count = (count: number) => () =>
    m.view_card_checklist_limit_count({ count });
  const checklist_labels: Record<CardChecklistLimit, () => string> = {
    progress: m.view_card_checklist_limit_progress,
    three: checklist_count(CARD_CHECKLIST_LIMITS.three),
    default: checklist_count(CARD_CHECKLIST_LIMITS.default),
    ten: checklist_count(CARD_CHECKLIST_LIMITS.ten),
    all: m.view_card_checklist_limit_all,
  };
  const description_labels: Record<CardDescriptionHeight, () => string> = {
    short: m.view_card_description_height_short,
    default: m.view_option_default,
    tall: m.view_card_description_height_tall,
    full: m.view_card_description_height_full,
  };
  const field_labels: Record<CardField, () => string> = {
    priority: m.task_priority,
    waiting: m.view_card_field_waiting,
    start: m.view_card_field_start,
    due: m.view_card_field_due,
    recurrence: m.task_repeat,
    created: m.view_card_field_created,
    labels: m.task_labels,
    checklist: m.task_checklist,
    description: m.view_card_field_description,
    description_length: m.view_card_field_description_length,
  };
</script>

{#snippet choice<
  Key extends
    | "column_gap"
    | "card_density"
    | "card_title_lines"
    | "card_checklist_limit"
    | "card_description_height"
>(key: Key, label: string, options: Record<ViewPreferences[Key], () => string>)}
  <DropdownMenu.Sub>
    <DropdownMenu.SubTrigger>{label}</DropdownMenu.SubTrigger>
    <DropdownMenu.SubContent>
      <DropdownMenu.RadioGroup
        value={view_preferences.values[key]}
        onValueChange={(value) =>
          view_preferences.set(key, value as ViewPreferences[Key])
        }
      >
        {#each Object.entries<() => string>(options) as [value, option] (value)}
          <DropdownMenu.RadioItem {value} closeOnSelect={false}>
            {option()}
          </DropdownMenu.RadioItem>
        {/each}
      </DropdownMenu.RadioGroup>
    </DropdownMenu.SubContent>
  </DropdownMenu.Sub>
{/snippet}

<DropdownMenu.Root>
  <DropdownMenu.Trigger>
    {#snippet child({ props })}
      <Button
        {...props}
        variant="outline"
        size="icon-sm"
        class="flex-none"
        aria-label={m.view_board_display()}
        title={m.view_board_display()}
      >
        <SlidersHorizontalIcon />
      </Button>
    {/snippet}
  </DropdownMenu.Trigger>
  <DropdownMenu.Content align="end" class="min-w-48">
    {@render choice("column_gap", m.view_column_gap(), gap_labels)}
    {@render choice("card_density", m.view_card_density(), density_labels)}
    {@render choice(
      "card_title_lines",
      m.view_card_title_lines(),
      title_labels,
    )}
    {@render choice(
      "card_checklist_limit",
      m.view_card_checklist_limit(),
      checklist_labels,
    )}
    {@render choice(
      "card_description_height",
      m.view_card_description_height(),
      description_labels,
    )}
    <DropdownMenu.Separator />
    <DropdownMenu.Group>
      <DropdownMenu.GroupHeading>
        {m.view_card_fields()}
      </DropdownMenu.GroupHeading>
      {#each CARD_FIELDS as field (field)}
        <DropdownMenu.CheckboxItem
          closeOnSelect={false}
          bind:checked={
            () => !view_preferences.hidden_card_fields.includes(field),
            (shown) => view_preferences.set_card_field_shown(field, shown)
          }
        >
          {field_labels[field]()}
        </DropdownMenu.CheckboxItem>
      {/each}
    </DropdownMenu.Group>
  </DropdownMenu.Content>
</DropdownMenu.Root>
