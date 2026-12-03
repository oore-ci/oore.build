import { zodResolver } from '@hookform/resolvers/zod'
import { useNavigate } from '@tanstack/react-router'
import { useForm, useWatch } from 'react-hook-form'
import * as z from 'zod'

import { toast } from '@/lib/toast'
import { getApiErrorMessage } from '@/lib/api-client/api-error'
import { useCreateServiceAccount } from '@/hooks/use-auth'
import { useAuthStore } from '@/stores/auth-store'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { ROLE_DESCRIPTIONS } from './-user-role-labels'

const ADMIN_ROLE_OPTIONS = {
  developer: 'Developer',
  qa_viewer: 'QA Viewer',
} as const

/** Only the owner can make an admin. */
const OWNER_ROLE_OPTIONS = { admin: 'Admin', ...ADMIN_ROLE_OPTIONS } as const

const serviceAccountSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Name is required')
    .max(64, 'Name must be at most 64 characters'),
  role: z.enum(['admin', 'developer', 'qa_viewer']),
})

type ServiceAccountForm = z.infer<typeof serviceAccountSchema>

export default function ServiceAccountDialog({
  onOpenChange,
  open,
}: {
  onOpenChange: (open: boolean) => void
  open: boolean
}) {
  const navigate = useNavigate()
  const isOwner = useAuthStore((s) => s.user?.role === 'owner')
  const createMutation = useCreateServiceAccount()
  const roleOptions = isOwner ? OWNER_ROLE_OPTIONS : ADMIN_ROLE_OPTIONS
  const form = useForm<ServiceAccountForm>({
    resolver: zodResolver(serviceAccountSchema),
    defaultValues: { name: '', role: 'developer' },
  })
  const selectedRole = useWatch({ control: form.control, name: 'role' })

  function submit(values: ServiceAccountForm) {
    createMutation.mutate(values, {
      onSuccess: (user) => {
        toast.success(`${values.name} created`, {
          description: 'Give it app access, then create a token for it.',
        })
        form.reset()
        onOpenChange(false)
        void navigate({
          to: '/settings/api-tokens',
          search: { for: user.id },
        })
      },
      onError: (error) =>
        form.setError('root', {
          message: getApiErrorMessage(error, {
            service_account_exists:
              'A service account with this name already exists.',
          }),
        }),
    })
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        onOpenChange(nextOpen)
        if (!nextOpen) form.clearErrors()
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New service account</DialogTitle>
          <DialogDescription>
            An account for a CI job or agent. It cannot sign in. It owns API
            tokens, so they keep working when people leave.
          </DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form className="space-y-4" onSubmit={form.handleSubmit(submit)}>
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Name</FormLabel>
                  <FormControl>
                    <Input {...field} autoFocus placeholder="deploy-bot" />
                  </FormControl>
                  <FormDescription>
                    Shown in the audit log wherever it acts.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="role"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Instance role</FormLabel>
                  <Select
                    value={field.value}
                    onValueChange={field.onChange}
                    items={roleOptions}
                  >
                    <FormControl>
                      <SelectTrigger className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {Object.entries(roleOptions).map(([value, label]) => (
                        <SelectItem key={value} value={value}>
                          {label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormDescription>
                    {ROLE_DESCRIPTIONS[selectedRole]}
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            {form.formState.errors.root?.message ? (
              <Alert variant="destructive">
                <AlertDescription>
                  {form.formState.errors.root.message}
                </AlertDescription>
              </Alert>
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={createMutation.isPending}>
                {createMutation.isPending ? (
                  <>
                    <Spinner className="size-4" />
                    Creating...
                  </>
                ) : (
                  'Create service account'
                )}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
