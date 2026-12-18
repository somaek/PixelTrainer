/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { createIntervalsApp } from '../server/intervalsApp.mjs';
import { registerStravaRoutes } from '../server/stravaApp.mjs';

export const config = {
  api: {
    bodyParser: false,
  },
};

const app = createIntervalsApp();
registerStravaRoutes(app);

export default app;
