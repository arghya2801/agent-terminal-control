import { describe, expect, it } from 'vitest';
import { compactsAt, edited, read } from './claudeSettings';

const file = '{\n    "hooks": { "Stop": [] },\n    "permissions": { "allow": ["Bash(ls)"] },\n    "model": "opus"\n}\n';

describe('claude settings', () => {
  it('compacts at the size picked for the chat, else the one in the file', () => {
    const set = { autoCompactWindow: 700_000 };
    expect(compactsAt(set, null, 1_000_000)).toBe(700_000);
    expect(compactsAt(set, 400_000, 1_000_000)).toBe(400_000);
    expect(compactsAt(set, null, 200_000)).toBeNull();
    expect(compactsAt({}, null, 1_000_000)).toBeNull();
    expect(compactsAt({ ...set, autoCompactEnabled: false }, 400_000, 1_000_000)).toBeNull();
  });
  it('changes one value and keeps the rest, its order and its indent', () => {
    const out = edited(file, 'permissions.defaultMode', 'plan');
    expect(JSON.parse(out)).toEqual({ hooks: { Stop: [] }, permissions: { allow: ['Bash(ls)'], defaultMode: 'plan' }, model: 'opus' });
    expect(Object.keys(JSON.parse(out))).toEqual(['hooks', 'permissions', 'model']);
    expect(out).toMatch(/^\{\n {4}"hooks"/);
  });
  it('removes a key set back to default, and the object that only held it', () => {
    expect(JSON.parse(edited(file, 'model', undefined))).not.toHaveProperty('model');
    expect(edited('{"permissions":{"defaultMode":"plan"}}', 'permissions.defaultMode', undefined)).toBe('{}\n');
  });
  it('hides attribution in the form older versions read, and leaves a custom one alone', () => {
    const off = JSON.parse(edited('', 'attribution', false));
    expect(off).toEqual({ attribution: { commit: '', pr: '' } });
    expect(read(off, 'attribution')).toBe(false);
    expect(read({ attribution: { commit: 'By me' } }, 'attribution')).toBe('custom');
  });
  it('refuses a file it cannot read', () => {
    expect(() => edited('{ "a": 1, }', 'model', 'opus')).toThrow();
    expect(() => edited('[]', 'model', 'opus')).toThrow();
  });
});
