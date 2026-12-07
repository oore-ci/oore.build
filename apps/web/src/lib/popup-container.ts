// UI SDK renders popups in place, in the top layer. Mount them on <body> as
// Base UI's portals did, so they don't inherit the styles (text-align, nested
// forms, parent selectors) of whatever row or card opened them.
export function popupContainer() {
  return document.body
}
