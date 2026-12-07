import { describe, expect, test } from 'vitest';
import { effectiveAntigravityModel, stageReasoningEffort } from '../utils/stageEffort';

describe('stageReasoningEffort', () => {
  test('uses fast defaults for writing and proofreading, and a deeper default for review', () => {
    expect(stageReasoningEffort('auto', 'write')).toBe('low');
    expect(stageReasoningEffort('auto', 'edit')).toBe('low');
    expect(stageReasoningEffort('auto', 'review')).toBe('medium');
    expect(stageReasoningEffort(undefined, 'review')).toBe('medium');
  });

  test('honours an explicit user choice in every stage', () => {
    expect(stageReasoningEffort('high', 'write')).toBe('high');
    expect(stageReasoningEffort('low', 'review')).toBe('low');
  });

  test('rewrites an Antigravity tier suffix to the actually applied effort', () => {
    expect(effectiveAntigravityModel('gemini-4-hydrogen-high', 'low')).toBe('gemini-4-hydrogen-low');
    expect(effectiveAntigravityModel('gemini-4-hydrogen-low', 'medium')).toBe('gemini-4-hydrogen-medium');
    expect(effectiveAntigravityModel('gemini-4-hydrogen', 'medium')).toBe('gemini-4-hydrogen');
    expect(effectiveAntigravityModel('gemini-4-hydrogen-high', 'auto')).toBe('gemini-4-hydrogen-high');
  });

  test('keeps the original Antigravity model when the requested tier is not available', () => {
    const available = ['gemini-4-hydrogen-high', 'gemini-4-hydrogen-low'];
    expect(effectiveAntigravityModel('gemini-4-hydrogen-high', 'medium', available)).toBe('gemini-4-hydrogen-high');
    expect(effectiveAntigravityModel('gemini-4-hydrogen-high', 'medium', ['gemini-4-hydrogen-medium'])).toBe('gemini-4-hydrogen-medium');
  });
});
