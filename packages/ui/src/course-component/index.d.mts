import type { CourseComponentDesign, CourseFrame } from '@xunjie/contracts/course-component-design';
import type { ConnectionDesign } from '@xunjie/contracts/course-connections';

export function renderCourseComponent(design: CourseComponentDesign, frames: CourseFrame[]): string;
export function renderConnectionComponent(design: ConnectionDesign): string;
export function renderAuthoredComponent(source: { title: string; markup: string; css: string; script: string; work?: { shape: unknown; initial: unknown } | undefined }): string;
