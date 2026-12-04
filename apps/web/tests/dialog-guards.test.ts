import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SRC_DIR = fileURLToPath(new URL('../src/', import.meta.url));

/**
 * A modal closes only through its own buttons or Escape, so a stray press outside it cannot discard what it holds. A native modal
 * receives presses on its backdrop as its own pointer events, and `closedby="any"` lets a press outside close it. So no `<dialog>`
 * may take a pointer handler, a `closedby` other than "none" or "closerequest", or spread props, which could carry either.
 *
 * This catches a slip back into the old habit, not a deliberate way around it. Known to pass unnoticed: a listener added through a
 * ref or on `document` or `window`, a pointer handler on an element that wraps the dialog, a child element that covers the dialog
 * and closes it on a click, a tag name held in a variable, `createElement`, and a modal built without `<dialog>`, such as
 * `<div role="dialog" aria-modal>` with its own backdrop.
 */
const POINTER_HANDLER = /^on(?:Click|DoubleClick|AuxClick|ContextMenu|Mouse|Pointer|Touch)/;
const CLOSED_BY = new Set(['closedby', 'closedBy']);
const CLOSED_BY_INSIDE_ONLY = new Set(['none', 'closerequest']);

// The Task Center drawer holds no input, so a click outside it loses nothing.
const OUTSIDE_CLICK_ALLOWED = ['components/TaskCenter.tsx task-drawer'];

type DialogTag = { file: string; line: number; className: string; backdropAttributes: string[] };

function findDialogs(text: string, file: string): DialogTag[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: DialogTag[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(source) === 'dialog') {
      let className = '';
      const backdropAttributes: string[] = [];
      for (const attribute of node.attributes.properties) {
        if (ts.isJsxSpreadAttribute(attribute)) {
          backdropAttributes.push(`{${attribute.getText(source).slice(1, -1).trim()}}`);
          continue;
        }
        const name = attribute.name.getText(source);
        const literal = attribute.initializer && ts.isStringLiteral(attribute.initializer) ? attribute.initializer.text : '';
        if (POINTER_HANDLER.test(name)) backdropAttributes.push(name);
        if (CLOSED_BY.has(name) && !CLOSED_BY_INSIDE_ONLY.has(literal)) backdropAttributes.push(name);
        if (name === 'className') className = literal;
      }
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      found.push({ file, line, className, backdropAttributes });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

// Only .tsx files can hold JSX.
const dialogs = readdirSync(SRC_DIR, { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.tsx'))
  .flatMap((file) => findDialogs(readFileSync(path.join(SRC_DIR, file), 'utf8'), file.split(path.sep).join('/')));

const allowed = (dialog: DialogTag) => OUTSIDE_CLICK_ALLOWED.includes(`${dialog.file} ${dialog.className}`);

describe('dialog guard', () => {
  it('flags pointer handlers, closedby="any" and spread props', () => {
    const [dialog] = findDialogs(
      '<dialog className="x" onMouseDown={close} onPointerDownCapture={close} onTouchEnd={close} closedby="any" {...props} onCancel={close} />',
      'fixture.tsx',
    );
    expect(dialog.backdropAttributes).toEqual(['onMouseDown', 'onPointerDownCapture', 'onTouchEnd', 'closedby', '{...props}']);
  });

  it('lets closedby through only as "none" or "closerequest"', () => {
    const found = findDialogs('<><dialog closedby="none" /><dialog closedBy="closerequest" /><dialog closedby={mode} /></>', 'fixture.tsx');
    expect(found.map((dialog) => dialog.backdropAttributes)).toEqual([[], [], ['closedby']]);
  });

  it('matches each allowed exception to exactly one dialog', () => {
    for (const entry of OUTSIDE_CLICK_ALLOWED) {
      expect(dialogs.filter((dialog) => `${dialog.file} ${dialog.className}` === entry), entry).toHaveLength(1);
    }
  });

  it('finds no other dialog that closes from outside', () => {
    const offending = dialogs
      .filter((dialog) => dialog.backdropAttributes.length > 0 && !allowed(dialog))
      .map((dialog) => `${dialog.file}:${dialog.line}  ${dialog.backdropAttributes.join(', ')}`);
    expect(offending).toEqual([]);
  });
});
