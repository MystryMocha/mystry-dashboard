import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SRC_DIR = fileURLToPath(new URL('../src/', import.meta.url));

/**
 * A modal closes only through its own buttons or Escape, so a stray press outside it cannot discard what it holds. A native modal
 * receives presses on its backdrop as its own pointer events, and `closedby="any"` turns on closing from outside, so every
 * `<dialog>` is refused both, and spread props, which could carry either.
 *
 * This catches a slip back into the old habit, not a deliberate way around it. Known to pass unnoticed: a listener added through a
 * ref, a child element that covers the dialog and closes it on a click, a tag name held in a variable, `createElement`, and a modal
 * built without `<dialog>`, such as `<div role="dialog" aria-modal>` with its own backdrop.
 */
const POINTER_HANDLER = /^on(?:Click|DoubleClick|AuxClick|ContextMenu|Mouse|Pointer|Touch)/;
const CLOSED_BY = new Set(['closedby', 'closedBy']);

// The Task Center drawer holds no input, so a click outside it loses nothing.
const OUTSIDE_CLICK_ALLOWED = ['components/TaskCenter.tsx task-drawer'];

const SOURCE_FILE = /\.(?:tsx?|mts|cts)$/;

function findSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(dir, entry.name);
    if (entry.isDirectory()) return findSources(target);
    return SOURCE_FILE.test(entry.name) ? [target] : [];
  });
}

type DialogTag = { file: string; line: number; className: string; backdropAttributes: string[] };

function findDialogs(text: string, file: string): DialogTag[] {
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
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
        if (POINTER_HANDLER.test(name) || CLOSED_BY.has(name)) backdropAttributes.push(name);
        if (name === 'className' && attribute.initializer && ts.isStringLiteral(attribute.initializer)) {
          className = attribute.initializer.text;
        }
      }
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      found.push({ file, line, className, backdropAttributes });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const dialogs = findSources(SRC_DIR).flatMap((file) =>
  findDialogs(readFileSync(file, 'utf8'), path.relative(SRC_DIR, file).split(path.sep).join('/')));

const allowed = (dialog: DialogTag) => OUTSIDE_CLICK_ALLOWED.includes(`${dialog.file} ${dialog.className}`);

describe('modal dialogs', () => {
  it('finds the dialogs', () => {
    expect(dialogs.map((dialog) => dialog.className)).toEqual(
      expect.arrayContaining(['confirm-dialog', 'file-edit-dialog', 'error-dialog', 'task-drawer']),
    );
  });

  it('flags every way of closing from the backdrop', () => {
    const [dialog] = findDialogs(
      '<dialog className="x" onMouseDown={close} onPointerDownCapture={close} onTouchEnd={close} closedby="any" {...props} onCancel={close} />',
      'fixture.tsx',
    );
    expect(dialog.backdropAttributes).toEqual(['onMouseDown', 'onPointerDownCapture', 'onTouchEnd', 'closedby', '{...props}']);
  });

  it('allow each exception for exactly one dialog', () => {
    for (const entry of OUTSIDE_CLICK_ALLOWED) {
      expect(dialogs.filter((dialog) => `${dialog.file} ${dialog.className}` === entry), entry).toHaveLength(1);
    }
  });

  it('do not close when the backdrop is pressed', () => {
    const offending = dialogs
      .filter((dialog) => dialog.backdropAttributes.length > 0 && !allowed(dialog))
      .map((dialog) => `${dialog.file}:${dialog.line}  ${dialog.backdropAttributes.join(', ')}`);
    expect(offending).toEqual([]);
  });
});
