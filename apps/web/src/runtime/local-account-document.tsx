import { renderToStaticMarkup } from 'react-dom/server'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { LearningView } from '../product/LearningApp'

/** The desktop's unbound account has one presentation. The host verifies its owner before serving it. */
export function renderLocalAccountDocument() {
  const router = createMemoryRouter([{ path: '*', element: <LearningView initialContext={{
    profile: 'local', account: null, identities: [], clientNamespace: '',
  }} /> }], { initialEntries: ['/?settings=account'] })
  try {
    // The account text is readable before the browser takes over. Actions become available with their real handlers.
    return renderToStaticMarkup(<RouterProvider router={router} />).replace(/<button\b/g, '<button disabled')
  } finally { router.dispose() }
}

/** The trusted renderer supplies the personal home inside the regular student shell at request time. */
export function renderLocalHomeFrame() {
  const router = createMemoryRouter([{ path: '*', element: <LearningView initialContext={{
    profile: 'local', account: null, clientNamespace: '', identities: [{ key: 'personal', identity: {
      kind: 'personal', name: '本地学习空间', environmentId: '', spaceId: '', principalId: '',
    } }],
  }} homeDocumentSlot={<template id="personal-home-body" />} /> }], { initialEntries: ['/'] })
  try {
    return renderToStaticMarkup(<RouterProvider router={router} />)
      .replace(/<(button|input|textarea|select)\b(?![^>]*\sdisabled(?:=|\s|>))/g, '<$1 disabled')
  } finally { router.dispose() }
}
