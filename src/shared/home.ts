// Where Factree keeps its files in a repo. Pure, shared by server and UI: every path is relative to
// the checkout, with forward slashes; the server joins it to the repo root.

/** The factory's own folder, kept out of git. */
export const HOME_DIR = '.factree';

/** Every spec has a folder here, with its design and tasks. */
export const SPECS_DIR = `${HOME_DIR}/specs`;

export const specFolder = (id: string): string => `${SPECS_DIR}/${id}`;

export const specFile = (id: string, name = 'spec.md'): string => `${specFolder(id)}/${name}`;
