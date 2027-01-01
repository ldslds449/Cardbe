<script lang="ts">
  import { getVersion } from "@tauri-apps/api/app";
  import { onMount } from "svelte";
  import LoaderCircleIcon from "@lucide/svelte/icons/loader-circle";
  import RefreshCwIcon from "@lucide/svelte/icons/refresh-cw";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Field from "#lib/components/ui/field/index.js";
  import * as Select from "#lib/components/ui/select/index.js";
  import { Separator } from "#lib/components/ui/separator/index.js";
  import { Switch } from "#lib/components/ui/switch/index.js";
  import { m } from "#lib/paraglide/messages.js";
  import {
    formatDate,
    language,
    isLanguagePreference,
  } from "#lib/i18n/index.js";
  import { logger } from "#lib/logger.js";
  import { board } from "../../board.svelte";
  import type { WeekStart } from "../../utils/task-date-range";
  import {
    FONT_SCALES,
    view_preferences,
    type FontSize,
  } from "../../view-preferences.svelte";

  const font_size_labels: Record<FontSize, () => string> = {
    small: m.settings_font_size_small,
    default: m.view_option_default,
    large: m.settings_font_size_large,
    xlarge: m.settings_font_size_xlarge,
  };

  function weekday_label(day: WeekStart): string {
    // January 7, 2024 is a Sunday.
    return formatDate(new Date(2024, 0, 7 + day), { weekday: "long" });
  }

  let {
    update_check_in_progress = false,
    onCheckForUpdates,
  }: {
    update_check_in_progress?: boolean;
    onCheckForUpdates: (manual?: boolean) => void | Promise<void>;
  } = $props();
  let saving = $state(false);
  let version = $state<string | null>(null);

  onMount(() => {
    getVersion()
      .then((value) => (version = value))
      .catch((error) => logger.warn("settings.version_load.failed", error));
  });

  async function changeLanguage(value: string) {
    if (!isLanguagePreference(value) || saving) {
      return;
    }
    saving = true;
    try {
      await board.set_language(value);
    } finally {
      saving = false;
    }
  }
</script>

<label for="settings-language" class="text-sm font-medium">
  {m.settings_language()}
</label>
<Select.Root
  type="single"
  value={language.preference}
  onValueChange={changeLanguage}
  disabled={saving}
>
  <Select.Trigger id="settings-language" class="w-full">
    {language.preference === "en"
      ? "English"
      : language.preference === "zh-TW"
        ? "繁體中文"
        : language.preference === "zh-CN"
          ? "简体中文"
          : m.settings_language_system()}
  </Select.Trigger>
  <Select.Content>
    <Select.Item value="system">{m.settings_language_system()}</Select.Item>
    <Select.Item value="en">English</Select.Item>
    <Select.Item value="zh-TW">繁體中文</Select.Item>
    <Select.Item value="zh-CN">简体中文</Select.Item>
  </Select.Content>
</Select.Root>
<Separator />
<Field.Field orientation="horizontal">
  <Field.Content>
    <Field.Label for="settings-font-size">
      {m.settings_font_size()}
    </Field.Label>
    <Field.Description id="settings-font-size-help">
      {m.settings_font_size_help()}
    </Field.Description>
  </Field.Content>
  <Select.Root
    type="single"
    value={view_preferences.values.font_size}
    onValueChange={(value) =>
      view_preferences.set("font_size", value as FontSize)
    }
  >
    <Select.Trigger
      id="settings-font-size"
      class="w-36 shrink-0"
      aria-describedby="settings-font-size-help"
    >
      {font_size_labels[view_preferences.values.font_size]()}
    </Select.Trigger>
    <Select.Content>
      {#each Object.keys(FONT_SCALES) as FontSize[] as size (size)}
        <Select.Item value={size}>{font_size_labels[size]()}</Select.Item>
      {/each}
    </Select.Content>
  </Select.Root>
</Field.Field>
<Separator />
<Field.Field orientation="horizontal">
  <Field.Content>
    <Field.Label for="settings-week-start">
      {m.settings_week_start()}
    </Field.Label>
    <Field.Description id="settings-week-start-help">
      {m.settings_week_start_help()}
    </Field.Description>
  </Field.Content>
  <Select.Root
    type="single"
    value={String(view_preferences.values.week_start)}
    onValueChange={(value) =>
      view_preferences.set("week_start", value === "1" ? 1 : 0)
    }
  >
    <Select.Trigger
      id="settings-week-start"
      class="w-36 shrink-0"
      aria-describedby="settings-week-start-help"
    >
      {weekday_label(view_preferences.values.week_start)}
    </Select.Trigger>
    <Select.Content>
      <Select.Item value="0">{weekday_label(0)}</Select.Item>
      <Select.Item value="1">{weekday_label(1)}</Select.Item>
    </Select.Content>
  </Select.Root>
</Field.Field>
<Separator />
<Field.Field orientation="horizontal">
  <Field.Content>
    <Field.Label for="settings-task-details">
      {m.settings_task_details_default()}
    </Field.Label>
    <Field.Description id="settings-task-details-help">
      {m.settings_task_details_default_help()}
    </Field.Description>
  </Field.Content>
  <Switch
    id="settings-task-details"
    checked={board.default_task_expand_mode}
    aria-describedby="settings-task-details-help"
    onCheckedChange={(expanded) =>
      void board.set_default_task_expand_mode(expanded)
    }
  />
</Field.Field>
<Separator />
<Field.Field orientation="horizontal">
  <Field.Content>
    <Field.Title>{m.settings_updates()}</Field.Title>
    <Field.Description>
      {version === null
        ? m.ui_loading()
        : m.settings_current_version({ version })}
    </Field.Description>
  </Field.Content>
  <Button
    variant="outline"
    disabled={update_check_in_progress}
    onclick={() => void onCheckForUpdates(true)}
  >
    {#if update_check_in_progress}
      <LoaderCircleIcon class="animate-spin" />
    {:else}
      <RefreshCwIcon />
    {/if}
    {m.ui_check_for_updates()}
  </Button>
</Field.Field>
