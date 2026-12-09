// Loaded on first use: the toast stack and the confirm dialog.
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  createConfirm,
  type ConfirmOptions,
} from '@ui-sdk/solid/alert-dialog'
import { createOverlays, OverlayHost } from '@ui-sdk/solid/overlays'
import { createToaster, Toast, ToastTitle } from '@ui-sdk/solid/toast'
import { onSettled } from 'solid-js'
import type { Overlays } from './overlays'

export default function Host(props: { onReady: (api: Overlays) => void }) {
  const overlays = createOverlays()
  const toast = createToaster({ overlays })
  const confirm = createConfirm({ overlays })
  onSettled(() => {
    props.onReady({
      notify: (line) => void toast(line),
      confirm: (ask) =>
        confirm({
          title: ask.title,
          description: ask.consequence,
          confirmLabel: ask.verb,
          cancelLabel: ask.keep ?? 'Cancel',
        }),
    })
  })
  return (
    <>
      <OverlayHost
        overlays={overlays}
        toast={{
          children: () => (
            <Toast>
              <ToastTitle />
            </Toast>
          ),
        }}
      />
      <AlertDialog controller={confirm.controller}>
        <AlertDialogBackdrop />
        <AlertDialogContent<ConfirmOptions>>
          {(state) => (
            <>
              <AlertDialogTitle>{state.payload?.title}</AlertDialogTitle>
              <AlertDialogDescription>
                {state.payload?.description}
              </AlertDialogDescription>
              <div class="acts">
                <AlertDialogClose class="btn">
                  {state.payload?.cancelLabel}
                </AlertDialogClose>
                <AlertDialogClose class="btn pri" value="confirm">
                  {state.payload?.confirmLabel}
                </AlertDialogClose>
              </div>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
