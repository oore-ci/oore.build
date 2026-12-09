/** What a page shows while its first answer is on the way. */
export function Pending() {
  return (
    <div class="page" aria-busy="true">
      <div class="skeleton" />
    </div>
  )
}
