import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { classifySupabaseError, toSourceError } from './newSupabaseErrorKind';

describe('classifySupabaseError', () => {
  it('detects a missing table', () => {
    assert.equal(classifySupabaseError({ code: '42P01', message: 'relation "x" does not exist' }), 'missing_table');
    assert.equal(classifySupabaseError({ code: 'PGRST205', message: "Could not find the table 'public.x'" }), 'missing_table');
  });
  it('detects a missing column', () => {
    assert.equal(classifySupabaseError({ code: '42703', message: 'column x does not exist' }), 'missing_column');
  });
  it('detects permission problems', () => {
    assert.equal(classifySupabaseError({ code: '42501', message: 'permission denied for table x' }), 'permission_denied');
    assert.equal(classifySupabaseError({ status: 403, message: 'forbidden' }), 'permission_denied');
    assert.equal(classifySupabaseError({ message: 'new row violates row-level security policy' }), 'permission_denied');
  });
  it('detects network failures', () => {
    assert.equal(classifySupabaseError({ message: 'TypeError: Failed to fetch' }), 'network');
  });
  it('detects invalid queries', () => {
    assert.equal(classifySupabaseError({ code: '22P02', message: 'invalid input syntax for type uuid' }), 'invalid_query');
  });
  it('never classifies a missing error as success', () => {
    assert.equal(classifySupabaseError(null), 'unknown');
    assert.equal(classifySupabaseError({ message: 'something else' }), 'unknown');
  });
  it('builds a source error that keeps the real message', () => {
    const e = toSourceError('new_recipes', { code: '42P01', message: 'relation "new_recipes" does not exist' });
    assert.equal(e.kind, 'missing_table');
    assert.equal(e.source, 'new_recipes');
    assert.match(e.message, /does not exist/);
  });
});
