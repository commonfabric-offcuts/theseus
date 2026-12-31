import test from 'node:test';
import * as timing from '../web/action-timing.mjs';
import { probeOpeningVisibility } from './fixtures/opening_visibility_2164.mjs';

test('opening visibility and cards use the opening clock through frame two', async () => {
  await probeOpeningVisibility(timing);
});
