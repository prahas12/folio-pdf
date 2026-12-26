import { describe, expect, it } from 'vitest';
import {
  isPdfExtension,
  isSafeExternalUrl,
  parsePageInput
} from '../src/shared/validation';

describe('validation helpers', () => {
  it('allows only safe external URL protocols', () => {
    expect(isSafeExternalUrl('https://example.com/doc')).toBe(true);
    expect(isSafeExternalUrl('http://example.com')).toBe(true);
    expect(isSafeExternalUrl('mailto:team@example.com')).toBe(true);
    expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeExternalUrl('file:///C:/Windows/System32/cmd.exe')).toBe(false);
    expect(isSafeExternalUrl('data:text/html,hi')).toBe(false);
    expect(isSafeExternalUrl('https://example.com/\nnewline')).toBe(false);
    expect(isSafeExternalUrl('')).toBe(false);
  });

  it('validates PDF extensions case-insensitively', () => {
    expect(isPdfExtension('C:\\docs\\sample.PDF')).toBe(true);
    expect(isPdfExtension('sample.pdf')).toBe(true);
    expect(isPdfExtension('sample.txt')).toBe(false);
    expect(isPdfExtension('')).toBe(false);
  });

  it('parses page inputs strictly within bounds', () => {
    expect(parsePageInput('1', 3)).toBe(1);
    expect(parsePageInput(' 3 ', 3)).toBe(3);
    expect(parsePageInput('0', 3)).toBeNull();
    expect(parsePageInput('4', 3)).toBeNull();
    expect(parsePageInput('2a', 3)).toBeNull();
    expect(parsePageInput('', 3)).toBeNull();
  });
});
