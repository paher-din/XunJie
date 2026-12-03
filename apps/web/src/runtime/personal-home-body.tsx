import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import type { LearningActivity } from '@xunjie/contracts/learning-data'
import { HomeNavigationProvider } from '../lib/homeCourseNavigation'
import { localLearningAccountName, ProductHome } from '../product/ProductHome'

/** The desktop renders the same home as the browser. Its event handlers are installed by the browser. */
export function renderPersonalHome(data: { activities: LearningActivity[]; projectTitles: Record<string, string> }) {
  const noop = () => {}
  return renderToStaticMarkup(<MemoryRouter><HomeNavigationProvider scope="personal">
    <ProductHome accountName={localLearningAccountName} personalKey="personal" personalActivities={data.activities}
      projectTitles={data.projectTitles} schoolActivities={[]} courses={[]} dashboardKey="" busy={false} includeLayoutTemplates
      onOpenActivity={noop} onOpenCourse={noop} onOpenTask={noop} onStartConversation={noop} onRefresh={noop} />
  </HomeNavigationProvider></MemoryRouter>, { identifierPrefix: 'personal-home-' }).replace(/<button\b(?![^>]*\sdisabled(?:=|\s|>))/g, '<button disabled')
}
