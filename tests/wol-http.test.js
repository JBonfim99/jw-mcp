import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wolResponseProblem } from '../src/tools/wol-http.js';

const realPage = '<html><body>' + 'x'.repeat(5000) + '</body></html>';

test('wolResponseProblem aceita página real 200', () => {
  assert.equal(wolResponseProblem(200, realPage), null);
});

test('wolResponseProblem rejeita 202 vazio do Akamai', () => {
  assert.match(wolResponseProblem(202, ''), /HTTP 202/);
});

test('wolResponseProblem rejeita 200 sem conteúdo', () => {
  assert.match(wolResponseProblem(200, '   '), /sem conteúdo/);
});

test('wolResponseProblem rejeita página pequena de desafio', () => {
  assert.match(wolResponseProblem(200, '<html><script src="/bm-verify"></script></html>'), /desafio/);
});

test('wolResponseProblem não confunde página real que cita "akamai"', () => {
  assert.equal(wolResponseProblem(200, realPage + 'akamai'), null);
});
