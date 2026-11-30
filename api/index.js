/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { createIntervalsApp } from '../server/intervalsApp.mjs';

export const config = {
  api: {
    bodyParser: false,
  },
};

const app = createIntervalsApp();

export default app;
