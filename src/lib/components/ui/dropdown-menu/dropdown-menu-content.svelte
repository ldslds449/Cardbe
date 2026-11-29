<script lang="ts">
  import { cn } from "#lib/utils.js";
  import { DropdownMenu as DropdownMenuPrimitive } from "bits-ui";
  import { ScrollArea } from "#lib/components/ui/scroll-area/index.js";

  let {
    ref = $bindable(null),
    sideOffset = 4,
    portalProps,
    class: className,
    children,
    ...restProps
  }: DropdownMenuPrimitive.ContentProps & {
    portalProps?: DropdownMenuPrimitive.PortalProps;
  } = $props();
</script>

<DropdownMenuPrimitive.Portal {...portalProps}>
  <DropdownMenuPrimitive.Content
    bind:ref
    data-slot="dropdown-menu-content"
    {sideOffset}
    class={cn(
      "bg-popover text-popover-foreground data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 max-h-[max(var(--bits-dropdown-menu-content-available-height),9rem)] origin-(--bits-dropdown-menu-content-transform-origin) z-50 box-content flex min-w-[8rem] flex-col overflow-hidden rounded-md border shadow-md outline-none",
      className,
    )}
    {...restProps}
  >
    <!-- Keep about four rows: capping at the space beside the trigger lets the
      menu shrink to one row, and bits-ui's flip (run before size) then never
      moves it to the roomier side. Content-box sizing lets the viewport
      inherit the space inside the border.
      The scrollbar only exists while items overflow; then items stop before it
      so their highlight is not covered. -->
    <ScrollArea
      type="auto"
      class="max-h-[inherit] min-h-0 [&>[data-slot=scroll-area-viewport]]:max-h-[inherit] [&>[data-slot=scroll-area-viewport]]:p-1 [&:has(>[data-slot=scroll-area-scrollbar])>[data-slot=scroll-area-viewport]]:pe-2.5"
    >
      {@render children?.()}
    </ScrollArea>
  </DropdownMenuPrimitive.Content>
</DropdownMenuPrimitive.Portal>
