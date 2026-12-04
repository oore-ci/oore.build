import { useState } from 'react'
import { QrCode } from '@/components/qr-code'
import { HugeiconsIcon } from '@hugeicons/react'
import { Copy01Icon, Share08Icon } from '@hugeicons/core-free-icons'
import { toast } from '@/lib/toast'

import type {
  Artifact,
  CreateScopedDownloadTokenResponse,
} from '@oore/client/models'
import {
  useArtifactDownloadLink,
  useCreateScopedDownloadToken,
} from '@/hooks/use-builds'
import { relativeTime } from '@/lib/format-utils'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Row } from '@/components/layout/row'
import { Stack } from '@/components/layout/stack'
import { textVariants } from '@/lib/recipes'

const TTL_OPTIONS = [
  { value: '3600', label: '1 hour' },
  { value: '21600', label: '6 hours' },
  { value: '86400', label: '24 hours' },
  { value: '604800', label: '7 days' },
] as const

export default function ArtifactShareMenu({
  artifact,
  open,
  onOpenChange,
}: {
  artifact: Artifact
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const downloadMutation = useArtifactDownloadLink()
  const createTokenMutation = useCreateScopedDownloadToken()
  const [dialogOpen, setDialogOpen] = useState(false)
  const [ttlSecs, setTtlSecs] = useState('86400')
  const [singleUse, setSingleUse] = useState(false)
  const [createdToken, setCreatedToken] =
    useState<CreateScopedDownloadTokenResponse | null>(null)

  function copyDownloadLink() {
    downloadMutation.mutate(artifact.id, {
      onSuccess: (response) => {
        void navigator.clipboard.writeText(response.download_url).then(
          () =>
            toast.success(
              `Download link for ${artifact.name} copied. It works for 15 minutes.`,
            ),
          () => toast.error('Failed to copy link'),
        )
      },
      onError: (error) => {
        toast.error(`Failed to get link for ${artifact.name}: ${error.message}`)
      },
    })
  }

  function openShareDialog() {
    setCreatedToken(null)
    setTtlSecs('86400')
    setSingleUse(false)
    setDialogOpen(true)
  }

  function createShareLink() {
    createTokenMutation.mutate(
      {
        artifactId: artifact.id,
        data: { ttl_secs: Number(ttlSecs), single_use: singleUse },
      },
      {
        onSuccess: setCreatedToken,
        onError: (error) => {
          toast.error(`Failed to create share link: ${error.message}`)
        },
      },
    )
  }

  function copyShareUrl() {
    if (!createdToken) return
    void navigator.clipboard.writeText(createdToken.download_url).then(
      () => toast.success('Share link copied'),
      () => toast.error('Failed to copy link'),
    )
  }

  return (
    <>
      <DropdownMenu open={open} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger
          render={
            <Button
              variant="outline"
              size="sm"
              aria-label={`Share options for ${artifact.name}`}
              title="Share options"
            />
          }
        >
          <HugeiconsIcon icon={Share08Icon} />
          Share
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto">
          <DropdownMenuGroup>
            <DropdownMenuItem
              onClick={copyDownloadLink}
              disabled={downloadMutation.isPending}
            >
              <HugeiconsIcon icon={Copy01Icon} />
              <span className="flex flex-col">
                Copy download link
                <span className={textVariants({ variant: 'caption' })}>
                  Anyone with it can download for 15 minutes
                </span>
              </span>
            </DropdownMenuItem>
            <DropdownMenuItem onClick={openShareDialog}>
              <HugeiconsIcon icon={Share08Icon} />
              <span className="flex flex-col">
                Create share link…
                <span className={textVariants({ variant: 'caption' })}>
                  Lasts 1 hour to 7 days, no sign-in needed
                </span>
              </span>
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {createdToken ? 'Share link created' : 'Create share link'}
            </DialogTitle>
            <DialogDescription>
              {createdToken
                ? 'Copy this link to share. It will not be shown again.'
                : `Anyone with this link can download "${artifact.name}" without signing in until it expires or is revoked. Share it only with intended recipients.`}
            </DialogDescription>
          </DialogHeader>

          {createdToken ? (
            <div className="space-y-3">
              <Alert>
                <AlertDescription className="font-mono text-xs break-all">
                  {createdToken.download_url}
                </AlertDescription>
              </Alert>
              <QrCode
                value={createdToken.download_url}
                label={`Code that downloads ${artifact.name}`}
                className="mx-auto"
              />
              <Row gap={2} className={textVariants({ variant: 'caption' })}>
                <span>Expires {relativeTime(createdToken.expires_at)}</span>
                {createdToken.single_use ? (
                  <Badge variant="secondary" className="text-[10px]">
                    Single use
                  </Badge>
                ) : null}
              </Row>
              <DialogFooter>
                <Button
                  variant="secondary"
                  onClick={() => setDialogOpen(false)}
                >
                  Close
                </Button>
                <Button onClick={copyShareUrl}>
                  <HugeiconsIcon
                    icon={Copy01Icon}
                    size={14}
                    className="mr-1.5"
                  />
                  Copy link
                </Button>
              </DialogFooter>
            </div>
          ) : (
            <Stack gap={4}>
              <Stack gap={2}>
                <Label htmlFor="ttl-select">Expires after</Label>
                <Select<string>
                  items={TTL_OPTIONS}
                  value={ttlSecs}
                  onValueChange={(value) => {
                    if (value != null) setTtlSecs(value)
                  }}
                >
                  <SelectTrigger id="ttl-select">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {TTL_OPTIONS.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Stack>
              <Row gap={2}>
                <Checkbox
                  id="single-use"
                  checked={singleUse}
                  onCheckedChange={(checked) => setSingleUse(checked === true)}
                />
                <Label htmlFor="single-use" className="text-sm font-normal">
                  Limit to one download
                </Label>
              </Row>
              <DialogFooter>
                <Button
                  variant="secondary"
                  onClick={() => setDialogOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  onClick={createShareLink}
                  disabled={createTokenMutation.isPending}
                >
                  {createTokenMutation.isPending ? (
                    <>
                      <Spinner className="mr-1.5" />
                      Creating...
                    </>
                  ) : (
                    'Create link'
                  )}
                </Button>
              </DialogFooter>
            </Stack>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}
