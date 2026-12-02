import { createHash } from 'node:crypto';
import type { Course } from '@xunjie/contracts/courses';

export function courseCatalogTag(courses: Course[]): string {
  return '"' + createHash('sha256').update(JSON.stringify(courses)).digest('hex') + '"';
}
