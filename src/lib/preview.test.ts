import { describe, expect, it } from 'vitest';
import { parseCsv, sandboxed, themed, usesWeb } from './preview';

describe('sandboxed', () => {
  it('puts the policy after the doctype and before anything the page wrote', () => {
    expect(sandboxed('<!DOCTYPE html>\n<p>x')).toMatch(/^<!DOCTYPE html><meta http-equiv="Content-Security-Policy"/);
    expect(sandboxed('<!--> <script>x</script> --><!doctype html>')).toMatch(/^<meta http-equiv/);
  });

  it('never lets a page read plain http, where ATC itself answers', () => {
    for (const online of [false, true]) expect(sandboxed('', online)).not.toMatch(/http:|'self'|\*;/);
    expect(sandboxed('')).not.toContain('https:');
  });
});

it('puts the theme ahead of the page so its own styles win', () => {
  const page = themed('<!DOCTYPE html><style>body{color:red}</style>', { getPropertyValue: (n: string) => (n === '--fg' ? ' #eee' : '') });
  expect(page).toMatch(/^<!DOCTYPE html><style>:root\{--fg:#eee;.*<\/style><style>body/);
  expect(sandboxed(themed('<p>x', { getPropertyValue: () => '' }))).toMatch(/^<!doctype html><meta http-equiv/);
});

it('knows a page that needs the web', () => {
  expect(usesWeb('<script src="https://cdn.test/chart.js"></script>')).toBe(true);
  expect(usesWeb('<link rel="stylesheet" href="//fonts.test/x.css">')).toBe(true);
  expect(usesWeb('<a href="https://x.test">link</a><script src="data:text/javascript,1"></script>')).toBe(false);
});

describe('parseCsv', () => {
  it('reads quotes, escaped quotes, and line breaks inside a cell', () => {
    expect(parseCsv('a,b\r\n"1, 2","say ""hi""\nthere"\r\n\r\n3,\n')).toEqual([['a', 'b'], ['1, 2', 'say "hi"\nthere'], ['3', '']]);
  });

  it('finds the separator from the first line', () => {
    expect(parseCsv('"a,b";c;d\n1;2;3')).toEqual([['a,b', 'c', 'd'], ['1', '2', '3']]);
    expect(parseCsv('a\tb')).toEqual([['a', 'b']]);
  });
});
