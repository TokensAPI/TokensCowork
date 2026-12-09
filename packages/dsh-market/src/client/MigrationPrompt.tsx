/**
 * TokensCowork: the 0.7.x → 0.8 reinstall prompt at the top of Discover.
 *
 * Upgrading rebuilds the profile for the new Harness, so plugins installed from the 0.7.x market are missing. The
 * Host lists them (`/migration`); this prompt offers the ones the catalog still carries, installs them one after
 * another at the version the market answers for this person now (the same preview → execute flow as a single
 * install, so keyed access, the private Registry and rollout answers all apply), and remembers the answer.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Modal, StateDot } from '@deepseek-ai/dsh-client-ui-primitives'
import type { CatalogSnapshot } from '../contracts/generated/catalog-snapshot.js'
import type {
  MarketInstallationView,
  MarketMigrationResponse,
  MarketOperationApplication,
  MarketRestartReason,
  MarketSourceView,
} from '../api-types.js'
import { executeMarketOperation, previewMarketOperation, readMarketMigration, settleMarketMigration } from './api.js'
import type { MarketSettingsTabProps } from './MarketSettingsTab.js'

/** A catalog entry as Discover lists it. */
export interface MigrationCatalogEntry {
  readonly item: CatalogSnapshot['items'][number]
  readonly source: MarketSourceView
}

/** One finished reinstall, reported to the surface for its toasts, restart banner and inventory. */
export interface MigrationInstallResult {
  readonly packageName: string
  readonly application: MarketOperationApplication
  readonly restartReason?: MarketRestartReason
}

type Row =
  | { readonly status: 'checking' }
  | { readonly status: 'ready'; readonly previewId: string; readonly version?: string }
  | { readonly status: 'installing'; readonly version?: string }
  | { readonly status: 'done'; readonly version?: string }
  | { readonly status: 'failed'; readonly error: string }

interface Candidate {
  readonly packageName: string
  readonly entry: MigrationCatalogEntry
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message.trim() !== '' ? cause.message : fallback
}

export function MigrationPrompt({ catalog, installations, inventoryReady, onInstalled, t }: {
  /** The catalog entries Discover has loaded. */
  readonly catalog: readonly MigrationCatalogEntry[]
  /** The profile's market-managed plugins, once read. */
  readonly installations: readonly MarketInstallationView[]
  readonly inventoryReady: boolean
  readonly onInstalled: (results: readonly MigrationInstallResult[]) => void
  readonly t: MarketSettingsTabProps['t']
}) {
  const [migration, setMigration] = useState<MarketMigrationResponse>()
  const [hidden, setHidden] = useState(false)
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState<ReadonlyMap<string, Row>>(new Map())
  const [running, setRunning] = useState(false)
  const [settleError, setSettleError] = useState<string>()
  const request = useRef<AbortController | undefined>(undefined)

  useEffect(() => {
    const controller = new AbortController()
    readMarketMigration(controller.signal).then(setMigration, () => {
      // No profile to manage (web preview) or an older Host: nothing to offer.
    })
    return () => {
      controller.abort()
      request.current?.abort()
    }
  }, [])

  const installed = useMemo(() => new Set(installations.map(item => item.packageName)), [installations])
  const candidates = useMemo((): readonly Candidate[] => {
    if (migration === undefined || !inventoryReady) return []
    return migration.packages.flatMap(({ packageName }) => {
      const entry = catalog.find(value => value.item.package?.name === packageName)
      return entry === undefined || (installed.has(packageName) && rows.get(packageName)?.status !== 'done')
        ? []
        : [{ packageName, entry }]
    })
  }, [catalog, installed, inventoryReady, migration, rows])
  // Rows already reinstalled in this run stay in the dialog until it closes.
  const pending = candidates.filter(candidate => rows.get(candidate.packageName)?.status !== 'done')

  const setRow = (packageName: string, row: Row) => {
    setRows(current => new Map(current).set(packageName, row))
  }

  const settle = async (outcome: 'reinstalled' | 'dismissed'): Promise<boolean> => {
    setSettleError(undefined)
    try {
      await settleMarketMigration(outcome)
      setMigration(current => current === undefined ? current : { ...current, handled: true })
      return true
    } catch {
      setSettleError(t('migrationSaveFailed'))
      return false
    }
  }

  const check = async (targets: readonly Candidate[]) => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    for (const { packageName } of targets) setRow(packageName, { status: 'checking' })
    for (const { packageName, entry } of targets) {
      try {
        const preview = await previewMarketOperation({
          action: 'install',
          sourceRecordId: entry.source.sourceRecordId,
          itemId: entry.item.id,
        }, controller.signal)
        if (controller.signal.aborted) return
        setRow(packageName, { status: 'ready', previewId: preview.previewId, ...(preview.version === undefined ? {} : { version: preview.version }) })
      } catch (cause) {
        if (controller.signal.aborted) return
        setRow(packageName, { status: 'failed', error: errorText(cause, t('previewError')) })
      }
    }
  }

  const openDialog = () => {
    setOpen(true)
    void check(pending)
  }

  const closeDialog = () => {
    if (running) return
    request.current?.abort()
    setOpen(false)
    setRows(current => new Map([...current].filter(([, row]) => row.status === 'done')))
  }

  const installAll = async () => {
    const controller = new AbortController()
    request.current = controller
    setRunning(true)
    const results: MigrationInstallResult[] = []
    let failed = false
    for (const { packageName } of pending) {
      const row = rows.get(packageName)
      if (row?.status !== 'ready') {
        failed = true
        continue
      }
      setRow(packageName, { status: 'installing', ...(row.version === undefined ? {} : { version: row.version }) })
      try {
        const result = await executeMarketOperation(row.previewId, controller.signal)
        if (result.action !== 'install') throw new Error(t('executeError'))
        setRow(packageName, { status: 'done', version: result.version })
        results.push({
          packageName: result.packageName,
          application: result.application,
          ...(result.restartReason === undefined ? {} : { restartReason: result.restartReason }),
        })
      } catch (cause) {
        if (controller.signal.aborted) break
        failed = true
        setRow(packageName, { status: 'failed', error: errorText(cause, t('executeError')) })
      }
    }
    setRunning(false)
    if (results.length > 0) onInstalled(results)
    if (!failed) {
      await settle('reinstalled')
    }
  }

  // The dialog stays until the person closes it, also after the answer was saved.
  const prompting = migration !== undefined && !migration.handled && !hidden && pending.length > 0
  if (!prompting && !open) return null
  const dialogRows = candidates.filter(candidate => open && rows.has(candidate.packageName))
  const checking = dialogRows.some(candidate => rows.get(candidate.packageName)?.status === 'checking')
  const ready = dialogRows.some(candidate => rows.get(candidate.packageName)?.status === 'ready')
  const finished = !running && dialogRows.length > 0 && dialogRows.every(candidate => {
    const status = rows.get(candidate.packageName)?.status
    return status === 'done' || status === 'failed'
  })

  return (
    <>
      {prompting && (
        <div className="dshMarketBanner dshMarketRestartBanner dshMarketMigrationBanner" role="status">
          <div className="dshMarketRestartBannerText">
            <strong>{t('migrationTitle')}</strong>
            <span>{t('migrationBody')}</span>
            <span className="dshMarketRestartBannerPlugins">
              {t('restartBannerPlugins')}: {pending.map(candidate => candidate.entry.item.displayName).join(', ')}
            </span>
            {settleError !== undefined && <div className="dshMarketError" role="alert">{settleError}</div>}
          </div>
          <Button variant="ghost" disabled={running} onClick={() => {
            void settle('dismissed').then(saved => { if (saved) setHidden(true) })
          }}>{t('migrationDismiss')}</Button>
          <Button variant="primary" disabled={running} onClick={openDialog}>{t('migrationReinstall')}</Button>
        </div>
      )}
      <Modal
        open={open}
        className="dshMarketModal"
        contentClassName="dshMarketModalContent"
        onClose={closeDialog}
        title={t('migrationConfirmTitle')}
        closeLabel={t('close')}
        description={t('migrationConfirmBody')}
        footer={<div className="dshMarketModalActions">
          {finished
            ? <Button variant="primary" onClick={closeDialog}>{t('close')}</Button>
            : <>
                <Button variant="ghost" disabled={running} onClick={closeDialog}>{t('cancel')}</Button>
                <Button variant="primary" disabled={running || checking || !ready} onClick={() => { void installAll() }}>
                  {running ? t('installing') : t('migrationConfirm')}
                </Button>
              </>}
        </div>}
      >
        <ul className="dshMarketMigrationList">
          {dialogRows.map(({ packageName, entry }) => {
            const row = rows.get(packageName)
            const version = row !== undefined && 'version' in row ? row.version : undefined
            return (
              <li key={packageName} data-package={packageName} data-status={row?.status}>
                <StateDot
                  state={row?.status === 'done' ? 'done' : row?.status === 'failed' ? 'error'
                    : row?.status === 'ready' ? 'idle' : 'ongoing'}
                  size={10}
                />
                <strong>{entry.item.displayName}</strong>
                {version !== undefined && <span>v{version}</span>}
                <span>{row?.status === 'failed' ? row.error : t(
                  row?.status === 'done' ? 'migrationDone'
                    : row?.status === 'installing' ? 'installing'
                      : row?.status === 'ready' ? 'migrationReady' : 'checkingInstallMethod',
                )}</span>
              </li>
            )
          })}
        </ul>
      </Modal>
    </>
  )
}
