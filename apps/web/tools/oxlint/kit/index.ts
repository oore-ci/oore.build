// The rules that keep screens inside the kit. Most run on
// `apps/web/src/screens/**` only; the kit and the shell are where
// classes, styles and HTML elements are allowed to live. `sdk-controls`
// runs on the whole app: every control is a UI SDK component.
import { defineRule, eslintCompatPlugin } from '@oxlint/plugins'

import type { ESTree } from '@oxlint/plugins'

/** Attributes that restyle an element from outside the kit. */
const STYLING_ATTRIBUTES = new Set(['class', 'className', 'classList', 'style'])

/** The one HTML element a screen may write. */
const LINK = 'a'

/**
 * What a screen may import: the reactive core, the router, server data, the
 * kit's index (never a file inside it) and its own neighbours.
 */
const ALLOWED_IMPORTS =
  /^(?:solid-js|@solidjs\/router|@tanstack\/solid-query|@oore\/client\/[\w-]+|\.\.\/kit|\.\.\/data\/[\w-]+|\.\/[\w-]+)$/

/** A string longer than this is prose, and prose does not belong in a screen. */
const MAX_WORDS = 8

/** A route or tab that needs more sections than this needs another tab. */
const MAX_SECTIONS = 3

/** Parts whose one line of text is the point: the confirm's consequence and the empty line. */
const PROSE_PROPERTY = 'consequence'
const PROSE_PART = 'Empty'

const noClassRule = defineRule({
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow class and style attributes in screens.',
    },
    messages: {
      styled:
        'A screen may not set `{{name}}`. Use a kit part, or add what is missing to the kit.',
    },
  },
  createOnce(context) {
    return {
      JSXAttribute(node) {
        if (node.name.type !== 'JSXIdentifier') return
        if (!STYLING_ATTRIBUTES.has(node.name.name)) return
        context.report({
          node,
          messageId: 'styled',
          data: { name: node.name.name },
        })
      },
    }
  },
})

const kitOnlyRule = defineRule({
  meta: {
    type: 'problem',
    docs: {
      description:
        'Screens are built from kit parts and links, and import parts only from the kit index.',
    },
    messages: {
      element:
        'A screen may not write <{{name}}>. The only HTML element a screen may write is a link; everything else is a kit part.',
      source:
        'A screen may not import from "{{source}}". Import parts from "../kit" and data from "../data".',
    },
  },
  createOnce(context) {
    return {
      JSXOpeningElement(node) {
        if (node.name.type !== 'JSXIdentifier') return
        const name = node.name.name
        if (name === LINK || !/^[a-z]/.test(name)) return
        context.report({ node, messageId: 'element', data: { name } })
      },
      ImportDeclaration(node) {
        if (node.importKind === 'type') return
        const source = node.source.value
        if (ALLOWED_IMPORTS.test(source)) return
        context.report({ node, messageId: 'source', data: { source } })
      },
    }
  },
})

/**
 * Native elements the UI SDK has a component for, and the component to use.
 * The kit wraps them; nothing in the app writes the element itself.
 */
const SDK_ELEMENTS = new Map([
  ['button', 'Button, Toggle or a part trigger'],
  ['input', 'Input, PasswordInput, NumberInput, FileInput or Checkbox'],
  ['textarea', 'Textarea'],
  ['select', 'Select'],
  ['option', 'SelectItem or ComboboxItem'],
  ['label', 'FieldLabel or Label'],
  ['fieldset', 'FieldSet'],
  ['legend', 'FieldLegend'],
  ['progress', 'Progress'],
  ['meter', 'Meter'],
  ['dialog', 'Dialog, AlertDialog or Drawer'],
  ['details', 'Collapsible or Accordion'],
  ['summary', 'CollapsibleTrigger'],
])

/** Widget roles the UI SDK draws; writing one by hand rebuilds a component. */
const SDK_ROLES = new Set([
  'alertdialog',
  'button',
  'checkbox',
  'combobox',
  'dialog',
  'listbox',
  'menu',
  'menubar',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'meter',
  'option',
  'progressbar',
  'radio',
  'radiogroup',
  'scrollbar',
  'searchbox',
  'separator',
  'slider',
  'spinbutton',
  'switch',
  'tab',
  'tablist',
  'tabpanel',
  'textbox',
  'toolbar',
  'tooltip',
  'tree',
  'treegrid',
  'treeitem',
])

const sdkControlsRule = defineRule({
  meta: {
    type: 'problem',
    docs: {
      description:
        'Every control is a UI SDK component: no native control elements and no hand-written widget roles.',
    },
    messages: {
      element:
        '<{{name}}> is a control the UI SDK ships. Use its {{use}} from "@ui-sdk/solid" (in the kit), not the native element.',
      role: 'role="{{role}}" rebuilds a UI SDK component by hand. Use the "@ui-sdk/solid" component that has this role.',
    },
  },
  createOnce(context) {
    return {
      JSXOpeningElement(node) {
        if (node.name.type !== 'JSXIdentifier') return
        const use = SDK_ELEMENTS.get(node.name.name)
        if (use === undefined) return
        context.report({
          node,
          messageId: 'element',
          data: { name: node.name.name, use },
        })
      },
      JSXAttribute(node) {
        if (node.name.type !== 'JSXIdentifier' || node.name.name !== 'role') {
          return
        }
        if (node.value?.type !== 'Literal') return
        const role = String(node.value.value)
        if (!SDK_ROLES.has(role)) return
        context.report({ node, messageId: 'role', data: { role } })
      },
    }
  },
})

function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length
}

/** Whether the string sits where one line of prose is the part's purpose. */
function isProsePlace(node: ESTree.Node): boolean {
  for (
    let current: ESTree.Node | null = node.parent;
    current !== null;
    current = current.parent
  ) {
    if (
      current.type === 'Property' &&
      current.key.type === 'Identifier' &&
      current.key.name === PROSE_PROPERTY
    ) {
      return true
    }
    if (current.type === 'JSXOpeningElement') {
      return (
        current.name.type === 'JSXIdentifier' &&
        current.name.name === PROSE_PART
      )
    }
    if (current.type === 'ImportDeclaration') return true
  }
  return false
}

const noProseRule = defineRule({
  meta: {
    type: 'problem',
    docs: {
      description: `Disallow strings of more than ${MAX_WORDS} words in screens.`,
    },
    messages: {
      prose:
        'This string has {{count}} words; a screen may write at most {{max}}. Labels and values only: if the interface needs a sentence to be understood, change the interface.',
    },
  },
  createOnce(context) {
    const check = (node: ESTree.Node, text: string) => {
      const count = countWords(text)
      if (count <= MAX_WORDS || isProsePlace(node)) return
      context.report({
        node,
        messageId: 'prose',
        data: { count: String(count), max: String(MAX_WORDS) },
      })
    }
    return {
      Literal(node) {
        // A quoted `raw` marks a string literal.
        if (node.raw === null || !/^['"]/.test(node.raw)) return
        check(node, String(node.value))
      },
      TemplateLiteral(node) {
        check(
          node,
          node.quasis.map((quasi) => quasi.value.cooked ?? '').join(' '),
        )
      },
      JSXText(node) {
        check(node, node.value)
      },
    }
  },
})

const maxSectionsRule = defineRule({
  meta: {
    type: 'problem',
    docs: {
      description: `Disallow more than ${MAX_SECTIONS} sections in one route or tab.`,
    },
    messages: {
      tooMany:
        '{{count}} sections in one view; the limit is {{max}}. Move the rest behind a tab or onto its own page.',
    },
  },
  createOnce(context) {
    // One count per function: a route component, or the function that
    // renders one tab's body.
    let counts: Array<number> = []
    const enter = () => {
      counts.push(0)
    }
    const exit = (node: ESTree.Node) => {
      const count = counts.pop() ?? 0
      if (count <= MAX_SECTIONS) return
      context.report({
        node,
        messageId: 'tooMany',
        data: { count: String(count), max: String(MAX_SECTIONS) },
      })
    }
    return {
      Program() {
        counts = []
      },
      FunctionDeclaration: enter,
      FunctionExpression: enter,
      ArrowFunctionExpression: enter,
      'FunctionDeclaration:exit': exit,
      'FunctionExpression:exit': exit,
      'ArrowFunctionExpression:exit': exit,
      JSXOpeningElement(node) {
        if (node.name.type !== 'JSXIdentifier') return
        if (node.name.name !== 'Section' || counts.length === 0) return
        counts[counts.length - 1] = (counts.at(-1) ?? 0) + 1
      },
    }
  },
})

const kitPlugin = eslintCompatPlugin({
  meta: { name: 'kit' },
  rules: {
    'kit-only': kitOnlyRule,
    'max-sections': maxSectionsRule,
    'no-class': noClassRule,
    'no-prose': noProseRule,
    'sdk-controls': sdkControlsRule,
  },
})

export default kitPlugin
