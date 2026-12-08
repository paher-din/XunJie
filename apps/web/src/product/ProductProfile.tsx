import { useEffect, useRef, useState } from 'react'
import { AccountAvatar, ProfileCard } from '@xunjie/ui/foundation'
import { Markdown } from '@xunjie/ui/chat'
import { studentProfileDisplay } from './student-profile-display'
import { readStudentProfiles, type StudentProfilesSource } from './student-profiles-client'
import './product-settings.css'

/** Missing profile facts stay unknown, while the shared profile layout remains familiar. */
export function ProductProfile({ accountName, schoolName, profileSource, onClose, onSettings, onOpenPortrait }: {
  accountName: string; schoolName?: string; onClose(): void; onSettings(): void
  profileSource?: StudentProfilesSource; onOpenPortrait?: () => void
}) {
  const returnFocus = useRef<HTMLElement | null>(document.activeElement instanceof HTMLElement ? document.activeElement : null)
  const portraitKey = profileSource && JSON.stringify([profileSource.namespace, profileSource.key,
    profileSource.identity.environmentId, profileSource.identity.spaceId, profileSource.identity.principalId])
  return <ProfileCard open name={accountName} avatar={<AccountAvatar name={accountName} />}
    identity={schoolName ? [['学校', schoolName]] : []} onClose={onClose}
    onCloseAutoFocus={event => {
      event.preventDefault()
      if (document.activeElement?.matches('.product-settings-heading h1')) return
      if (returnFocus.current?.isConnected) returnFocus.current.focus({ preventScroll: true })
    }}
    portraitOverview={profileSource && <PlatformOverview key={portraitKey} source={profileSource} />}
    onOpenPortrait={onOpenPortrait}
    onAccountSettings={onSettings} />
}

function PlatformOverview({ source: { identity, key, namespace } }: { source: StudentProfilesSource }) {
  const [overview, setOverview] = useState<string>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    void readStudentProfiles({ identity, key, namespace }, controller.signal).then(({ platform }) => {
      if (!controller.signal.aborted) setOverview(platform ? studentProfileDisplay(platform.markdown).overview : '')
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true)
    })
    return () => controller.abort()
  }, [identity, key, namespace])

  if (failed) return <p className="product-profile-overview-status">暂时无法读取画像</p>
  if (overview === '') return <p className="product-profile-overview-status">暂无画像信息</p>
  return <div className="product-profile-overview" aria-busy={overview === undefined}>
    {overview && <Markdown text={overview} />}
  </div>
}
