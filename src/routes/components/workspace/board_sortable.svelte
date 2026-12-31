<script lang="ts">
  import type { Snippet } from "svelte";
  import type { Attachment } from "svelte/attachments";
  import { useSortable } from "@dnd-kit-svelte/svelte/sortable";

  let {
    id,
    index,
    children,
  }: {
    id: number;
    index: number;
    // The row is a <button>, so it must be the handle to start drags.
    children: Snippet<[Attachment<Element>]>;
  } = $props();

  const { ref, handleRef, isDragging } = useSortable({
    id: () => id,
    index: () => index,
    type: "board",
    accept: "board",
    group: "boards",
  });
</script>

<div class:opacity-50={isDragging.current} {@attach ref}>
  {@render children(handleRef)}
</div>
