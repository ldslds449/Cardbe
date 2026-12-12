<script lang="ts">
  import ShapesIcon from "@lucide/svelte/icons/shapes";
  import UserRoundIcon from "@lucide/svelte/icons/user-round";
  import CircleDotDashedIcon from "@lucide/svelte/icons/circle-dot-dashed";
  import WeightIcon from "@lucide/svelte/icons/weight";

  import { m } from "#lib/paraglide/messages.js";
  import { Badge } from "#lib/components/ui/badge/index.js";
  import { cn } from "#lib/utils.js";
  import { parse_label } from "../utils/label";

  let {
    label,
    class: className,
  }: {
    label: string;
    class?: string;
  } = $props();

  let parsed = $derived(parse_label(label));
  let accessible_label = $derived.by(() => {
    const value = parsed.value;
    switch (parsed.kind) {
      case "owner":
        return m.task_label_owner_value({ value });
      case "category":
        return m.task_label_category_value({ value });
      case "status":
        return m.task_label_status_value({ value });
      case "effort":
        return m.task_label_effort_value({ value });
      default:
        return value;
    }
  });
</script>

<Badge
  variant="secondary"
  class={cn("max-w-full", className)}
  title={accessible_label}
  aria-label={accessible_label}
>
  {#if parsed.kind === "owner"}
    <UserRoundIcon />
  {:else if parsed.kind === "category"}
    <ShapesIcon />
  {:else if parsed.kind === "status"}
    <CircleDotDashedIcon />
  {:else if parsed.kind === "effort"}
    <WeightIcon />
  {/if}
  <span class="overflow-hidden text-ellipsis">{parsed.value}</span>
</Badge>
