import type { Buffer } from 'node:buffer'

export function indexedStudyPdf(count?: number): Promise<Buffer>
export function damagedPdf(): Buffer
export function replacementPdf(): Buffer
export function rotatedCropPdf(): Buffer
export function scannedPdf(): Buffer
export function encryptedPdf(): Buffer
export const rotatedRegion: Readonly<{ x: number; y: number; width: number; height: number }>
export const fixturePassword: string
