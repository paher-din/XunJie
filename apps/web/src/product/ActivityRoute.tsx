import type { ComponentProps, ReactNode } from 'react'
import { ActivityPage } from './ActivityPage'
import { ActivityReferences, CourseRequirementsReference } from './ActivityReferences'

type ActivityRouteProps = Omit<ComponentProps<typeof ActivityPage>, 'details'>
  & Pick<ComponentProps<typeof ActivityReferences>, 'readOnly' | 'viewActive' | 'readCache' | 'takeFirstWorks'>
  & { details(requirements: ReactNode): ReactNode }

/** Load the workspace and its draft providers together before mounting the editor. */
export function ActivityRoute({ readOnly, viewActive, readCache, takeFirstWorks, details, ...page }: ActivityRouteProps) {
  const { activity, spaceKey, namespace, authorized } = page
  return <ActivityReferences activity={activity} spaceKey={spaceKey} namespace={namespace} authorized={authorized}
    readOnly={readOnly} viewActive={viewActive} readCache={readCache} takeFirstWorks={takeFirstWorks}>
    <ActivityPage {...page} details={details(activity.course ? <CourseRequirementsReference course={activity.course} /> : null)} />
  </ActivityReferences>
}
