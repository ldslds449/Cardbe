<script lang="ts">
  import * as DropdownMenu from "#lib/components/ui/dropdown-menu/index.js";
  import { m } from "#lib/paraglide/messages.js";
  import "#lib/i18n/locale.svelte.js";
  import {
    DENSITIES,
    view_preferences,
    type Density,
  } from "../../view-preferences.svelte";

  // A view's row height, for its display menu.
  let {
    preference,
    label,
  }: {
    preference: "calendar_row_height" | "gantt_row_height" | "table_density";
    label: string;
  } = $props();

  const option_labels: Record<Density, () => string> = {
    compact: m.view_card_density_compact,
    default: m.view_option_default,
    comfortable: m.view_card_density_comfortable,
  };
</script>

<DropdownMenu.RadioGroup
  value={view_preferences.values[preference]}
  onValueChange={(value) => view_preferences.set(preference, value as Density)}
>
  <DropdownMenu.GroupHeading>{label}</DropdownMenu.GroupHeading>
  {#each DENSITIES as density (density)}
    <DropdownMenu.RadioItem value={density} closeOnSelect={false}>
      {option_labels[density]()}
    </DropdownMenu.RadioItem>
  {/each}
</DropdownMenu.RadioGroup>
