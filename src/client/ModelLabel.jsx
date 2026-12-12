import { useEffect, useState } from 'react'
import { formatModelName } from './pricing.js'
import { QuotaRing } from './QuotaRing.jsx'

/** One slot contributor: native model name/multiplier + independent quota ring. */
export function ModelLabel({ provider, model, placement = 'trigger', store, pricingStore }) {
  const [, force] = useState(0)

  useEffect(() => {
    if (!pricingStore) return undefined
    return pricingStore.subscribe(() => force(n => n + 1))
  }, [pricingStore])

  useEffect(() => {
    if (pricingStore && provider?.id) void pricingStore.ensure(provider.id)
  }, [pricingStore, provider?.id])

  const metadata = pricingStore ? pricingStore.get(provider.id, model.id) : undefined
  const name = formatModelName(model.name, metadata)

  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', maxWidth: '100%',
      minWidth: 0, verticalAlign: 'middle',
    }}>
      <span translate="no" title={name} style={{
        minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis',
        whiteSpace: 'nowrap', flex: '0 1 auto',
      }}>
        {name}
      </span>
      <QuotaRing providerId={provider.id} providerName={provider.name} store={store} placement={placement} />
    </span>
  )
}
