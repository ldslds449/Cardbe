<script lang="ts">
  import { onMount } from "svelte";
  import { invoke, isTauri } from "@tauri-apps/api/core";
  import { toast } from "svelte-sonner";
  import { Button } from "#lib/components/ui/button/index.js";
  import {
    parseCommandError,
    translateCommandError,
  } from "#lib/command-errors.js";
  import { getLocale } from "#lib/i18n/index.js";
  import { m } from "#lib/paraglide/messages.js";
  import { fontState, selectFont } from "#lib/theme/font-manager.svelte.js";
  import { themes } from "#lib/theme/themes.js";
  import { selectTheme, themeState } from "#lib/theme/theme-manager.svelte.js";
  import { usableFonts } from "#lib/theme/usable-fonts.js";
  import CheckIcon from "@lucide/svelte/icons/check";
  import Combobox from "../combobox.svelte";

  let installed = $state.raw<string[]>([]);
  const fonts = $derived.by(() => {
    // A saved font stays visible even when it is no longer installed.
    const names = new Set(installed);
    if (fontState.family) {
      names.add(fontState.family);
    }
    return [
      {
        value: null,
        label: m.font_system(),
        font_family: "ui-sans-serif, system-ui, sans-serif",
      },
      ...[...names]
        .sort((a, b) => a.localeCompare(b, getLocale()))
        .map((name) => ({
          value: name,
          label: name,
          // Names never contain quotes or backslashes; see isFontFamily.
          font_family: `"${name}", ui-sans-serif, system-ui, sans-serif`,
        })),
    ];
  });

  onMount(() => {
    if (isTauri()) {
      void invoke<string[]>("list_font_families")
        .then(usableFonts)
        .then((names) => (installed = names))
        .catch((error) =>
          toast.error(m.font_list_error(), {
            description: translateCommandError(parseCommandError(error)),
          }),
        );
    }
  });
</script>

<fieldset
  class="space-y-3"
  disabled={!themeState.ready}
  aria-busy={themeState.saving}
>
  <legend class="text-sm font-medium">{m.theme_title()}</legend>
  <p class="text-sm text-muted-foreground">{m.theme_description()}</p>
  <Button
    variant="outline"
    aria-pressed={themeState.preference === "system"}
    onclick={() => void selectTheme("system")}
    class="w-full justify-between"
  >
    {m.theme_system()}
    {#if themeState.preference === "system"}
      <CheckIcon aria-hidden="true" />
    {/if}
  </Button>
  <div class="grid grid-cols-2 gap-2">
    {#each themes as theme (theme.id)}
      <Button
        variant="outline"
        class="h-auto flex-col items-stretch gap-2 p-2"
        aria-pressed={themeState.preference === theme.id}
        onclick={() => void selectTheme(theme.id)}
      >
        <span
          class="theme-preview flex h-8 items-center gap-1 rounded p-1"
          data-theme={theme.id}
          style="background:var(--background)"
          aria-hidden="true"
        >
          <span
            class="h-full flex-1 rounded-sm"
            style="background:var(--card)"
          ></span>
          <span
            class="h-full w-5 rounded-sm"
            style="background:var(--primary)"
          ></span>
        </span>
        <span class="flex items-center justify-between gap-1 text-xs">
          {theme.name()}
          {#if themeState.preference === theme.id}
            <CheckIcon class="size-3" aria-hidden="true" />
          {/if}
        </span>
      </Button>
    {/each}
  </div>
</fieldset>

<fieldset
  class="space-y-3"
  disabled={!fontState.ready}
  aria-busy={fontState.saving}
>
  <legend class="text-sm font-medium">{m.font_title()}</legend>
  <p class="text-sm text-muted-foreground">{m.font_description()}</p>
  <Combobox
    items={fonts}
    select_placeholder={m.font_title()}
    search_placeholder={m.font_search()}
    bind:selected_value={
      () => fontState.family, (family) => void selectFont(family)
    }
  />
</fieldset>
