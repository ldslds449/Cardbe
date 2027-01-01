<script lang="ts">
  import * as m from "#lib/paraglide/messages.js";
  import * as AlertDialog from "#lib/components/ui/alert-dialog/index.js";

  let {
    open = $bindable(false),
    description,
    onConfirm,
  }: {
    open: boolean;
    description: string;
    onConfirm: () => void;
  } = $props();

  let confirmed = false;

  function confirm_export() {
    confirmed = true;
    open = false;
  }

  // Rendering blocks the window, so it starts once this dialog is gone.
  function handle_open_change_complete(is_open: boolean) {
    if (!is_open && confirmed) {
      confirmed = false;
      onConfirm();
    }
  }
</script>

<AlertDialog.Root bind:open onOpenChangeComplete={handle_open_change_complete}>
  <AlertDialog.Content>
    <AlertDialog.Header>
      <AlertDialog.Title>{m.export_large_title()}</AlertDialog.Title>
      <AlertDialog.Description>{description}</AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel>{m.common_cancel()}</AlertDialog.Cancel>
      <AlertDialog.Action onclick={confirm_export}>
        {m.export_large_confirm()}
      </AlertDialog.Action>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
