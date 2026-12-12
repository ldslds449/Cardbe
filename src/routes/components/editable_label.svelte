<script lang="ts">
  import { Input } from "#lib/components/ui/input/index.js";
  import { cn } from "#lib/utils.js";
  import { tick } from "svelte";

  let {
    value = $bindable(""),
    onupdate = null,
    placeholder = "",
    class: className = "",
    disabled = false,
    /** Accessible name of the label when it can be renamed. */
    edit_label = "",
  } = $props();

  let editable = $state(false);
  let old_value: string = value;
  let input_el: HTMLElement | null = $state(null);
  let label_el: HTMLElement | null = $state(null);

  // Keys that end editing keep focus on the label instead of the page.
  async function refocus_label() {
    await tick();
    label_el?.focus();
  }

  $effect(() => {
    if (editable && input_el) {
      input_el.focus();
    }
  });

  function update_value() {
    if (old_value !== value) {
      if (onupdate !== null) {
        onupdate(value);
      }
    }
    old_value = value;
    editable = false;
  }

  function handle_keydown(event: KeyboardEvent) {
    if (event.key === "Enter") {
      event.preventDefault();
      update_value();
      void refocus_label();
    } else if (event.key === "Escape") {
      event.preventDefault();
      value = old_value;
      editable = false;
      void refocus_label();
    }
  }

  function start_editing() {
    if (disabled) {
      return;
    }
    old_value = value;
    editable = true;
  }

  // Enter and F2 rename, as double-clicking does.
  function handle_label_keydown(event: KeyboardEvent) {
    if (event.key === "Enter" || event.key === "F2") {
      event.preventDefault();
      event.stopPropagation();
      start_editing();
    }
  }

  function handle_focusout(event: FocusEvent) {
    event.preventDefault();
    update_value();
  }
</script>

{#if editable}
  <Input
    type="text"
    {placeholder}
    class="max-w-full"
    bind:value
    bind:ref={input_el}
    onkeydown={handle_keydown}
    onfocusout={handle_focusout}
  />
{:else if disabled}
  <div class={cn("flex items-center h-full w-full select-none", className)}>
    <p class="text-ellipsis overflow-hidden py-1 max-w-full">
      {value}
    </p>
  </div>
{:else}
  <div
    bind:this={label_el}
    role="button"
    tabindex="0"
    aria-label={edit_label || undefined}
    class={cn(
      "flex items-center h-full w-full select-none rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
      className,
    )}
    ondblclick={start_editing}
    onkeydown={handle_label_keydown}
  >
    <p class="text-ellipsis overflow-hidden py-1 max-w-full">
      {value}
    </p>
  </div>
{/if}
