/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { CourseRoute } from './types.ts';
import { SHIPPED_COURSE_ROUTES } from './shippedCourses.ts';

/**
 * Shipped base-game single-race / classic courses automatically discovered from
 * `.json` files in `/src/courses`.
 */
export const DEFAULT_GPX_ROUTES: CourseRoute[] = SHIPPED_COURSE_ROUTES;
