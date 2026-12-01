// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { seriousViolations } from './axe';

it('the axe gate really fails on serious issues', async () => {
  document.body.innerHTML = '<main><img src="x.png"><button></button><input type="text"></main>';
  const v = await seriousViolations();
  expect(v.join('\n')).toMatch(/image-alt/);
  expect(v.join('\n')).toMatch(/button-name/);
});
