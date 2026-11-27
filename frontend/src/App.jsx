import { useMemo, useState } from 'react'
import './App.css'

const formatTime = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const formatDuration = (d) => d.replace('PT', '').replace('H', 'h ').replace('M', 'm').toLowerCase()
const formatDate = (s) => new Date(s + 'T12:00:00').toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })
const money = (n, cur = 'USD') => new Intl.NumberFormat([], { style: 'currency', currency: cur, maximumFractionDigits: 0 }).format(n)
const stopsLabel = (n) => (n === 0 ? 'Nonstop' : `${n} stop${n > 1 ? 's' : ''}`)
const splitCodes = (s) => s.split(/[,\s]+/).map((c) => c.trim().toUpperCase()).filter(Boolean)

function addDays(iso, days) {
  const d = new Date(iso + 'T12:00:00')
  d.setDate(d.getDate() + days)
  return d.toISOString().slice(0, 10)
}

function estimateSearches(p) {
  const dests = splitCodes(p.destinations)
  const rets = splitCodes(p.returnFrom)
  if (!p.departStart || !p.departEnd || !dests.length) return 0
  const days = Math.round((new Date(p.departEnd) - new Date(p.departStart)) / 86400000) + 1
  if (days < 1) return 0
  const nights = Math.max(0, Number(p.maxNights) - Number(p.minNights) + 1)
  const retCities = new Set(rets.length ? rets : dests)
  // outbound: each destination per departure day; return: each return city per possible return day
  return dests.length * days + retCities.size * (days + nights - 1)
}

function LegLine({ label, leg }) {
  return (
    <div className="leg-line">
      <span className="leg-tag">{label}</span>
      <span className="leg-route">{leg.origin} → {leg.destination}</span>
      <span className="leg-when">{formatDate(leg.date)} · {formatTime(leg.departure)}–{formatTime(leg.arrival)}</span>
      <span className="leg-meta">{leg.airline} · {formatDuration(leg.duration)} · {stopsLabel(leg.stops)}</span>
      <span className="leg-price">{money(leg.price, leg.currency)}</span>
    </div>
  )
}

function TripCard({ trip, best, bestLabel = 'Cheapest' }) {
  const openJaw = trip.destination !== trip.return_from
  return (
    <div className={`trip-card ${best ? 'best' : ''} ${trip.within_budget ? '' : 'over'}`}>
      <div className="trip-head">
        <div>
          {best && <span className="badge">{bestLabel}</span>}
          {!trip.within_budget && <span className="badge warn">Over budget</span>}
          <h3>
            Into {trip.destination}
            {openJaw ? <>, home from {trip.return_from}</> : ' and back'}
          </h3>
          <p className="trip-sub">
            {formatDate(trip.depart_date)} – {formatDate(trip.return_date)} · {trip.nights} nights
          </p>
        </div>
        <div className="trip-total">{money(trip.total, trip.currency)}</div>
      </div>
      <LegLine label="Out" leg={trip.outbound} />
      <LegLine label="Home" leg={trip.inbound} />
    </div>
  )
}

function PriceGrid({ trips, departDates, nightsList, selected, onSelect }) {
  const cell = {}
  for (const t of trips) {
    const k = `${t.depart_date}|${t.nights}`
    if (!cell[k] || t.total < cell[k].total) cell[k] = t
  }
  const values = Object.values(cell).map((t) => t.total)
  const min = Math.min(...values)
  const max = Math.max(...values)
  const level = (v) => (max === min ? 0 : (v - min) / (max - min))

  return (
    <div className="grid-wrap">
      <table className="price-grid">
        <thead>
          <tr>
            <th>Leave ↓ / Nights →</th>
            {nightsList.map((n) => <th key={n}>{n}</th>)}
          </tr>
        </thead>
        <tbody>
          {departDates.map((d) => (
            <tr key={d}>
              <th>{formatDate(d)}</th>
              {nightsList.map((n) => {
                const t = cell[`${d}|${n}`]
                const k = `${d}|${n}`
                if (!t) return <td key={n} className="empty">—</td>
                const l = level(t.total)
                return (
                  <td key={n}>
                    <button
                      className={`cell ${l === 0 ? 'lowest' : l < 0.34 ? 'low' : l < 0.67 ? 'mid' : 'high'} ${selected === k ? 'selected' : ''}`}
                      onClick={() => onSelect(selected === k ? null : k)}
                      title={`${t.destination} → ${t.return_from}`}
                    >
                      {money(t.total, t.currency)}
                    </button>
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">Cheapest total for each departure day and trip length across all your cities. Click a price to filter the list.</p>
    </div>
  )
}

function Planner() {
  const [prefs, setPrefs] = useState({
    home: 'JFK',
    destinations: 'CDG',
    returnFrom: 'CDG, BCN',
    departStart: '',
    departEnd: '',
    minNights: 5,
    maxNights: 7,
    adults: 1,
    budget: '',
  })
  const [plan, setPlan] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [onlyBudget, setOnlyBudget] = useState(false)
  const [cellFilter, setCellFilter] = useState(null)
  const [advice, setAdvice] = useState('')
  const [adviceLoading, setAdviceLoading] = useState(false)

  const set = (field) => (e) => setPrefs({ ...prefs, [field]: e.target.value })
  const searches = estimateSearches(prefs)
  const tooMany = searches > 60
  const ready = prefs.home && splitCodes(prefs.destinations).length && prefs.departStart && prefs.departEnd && !tooMany

  const runPlan = async () => {
    setLoading(true); setError(null); setPlan(null); setAdvice(''); setCellFilter(null)
    try {
      const body = {
        home: prefs.home,
        destinations: splitCodes(prefs.destinations),
        return_from: splitCodes(prefs.returnFrom),
        depart_start: prefs.departStart,
        depart_end: prefs.departEnd,
        min_nights: Number(prefs.minNights),
        max_nights: Number(prefs.maxNights),
        adults: Number(prefs.adults),
        budget: prefs.budget ? Number(prefs.budget) : null,
      }
      const res = await fetch('/api/plan', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.detail || 'Search failed')
      setPlan({ ...data, request: body })
    } catch (e) { setError(e.message) }
    finally { setLoading(false) }
  }

  const askAI = async () => {
    setAdviceLoading(true); setAdvice('')
    try {
      const res = await fetch('/api/plan/advice', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preferences: plan.request, trips: plan.trips }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.detail || 'AI request failed')
      setAdvice(`${data.advice}\n\n(${data.model})`)
    } catch (e) { setAdvice(`Couldn't get a recommendation: ${e.message}`) }
    finally { setAdviceLoading(false) }
  }

  const grid = useMemo(() => {
    if (!plan) return null
    const r = plan.request
    const days = Math.round((new Date(r.depart_end) - new Date(r.depart_start)) / 86400000) + 1
    return {
      departDates: Array.from({ length: days }, (_, i) => addDays(r.depart_start, i)),
      nightsList: Array.from({ length: r.max_nights - r.min_nights + 1 }, (_, i) => r.min_nights + i),
    }
  }, [plan])

  const routes = useMemo(() => {
    if (!plan) return []
    const best = {}
    for (const t of plan.trips) {
      const k = `${t.destination}→${t.return_from}`
      if (!best[k] || t.total < best[k].total) best[k] = t
    }
    return Object.values(best).sort((a, b) => a.total - b.total)
  }, [plan])

  const shown = useMemo(() => {
    if (!plan) return []
    return plan.trips
      .filter((t) => !onlyBudget || t.within_budget)
      .filter((t) => !cellFilter || `${t.depart_date}|${t.nights}` === cellFilter)
      .slice(0, 20)
  }, [plan, onlyBudget, cellFilter])

  return (
    <>
      <div className="panel">
        <div className="field-grid">
          <label>Home airport
            <input value={prefs.home} onChange={(e) => setPrefs({ ...prefs, home: e.target.value.toUpperCase() })} placeholder="JFK" />
          </label>
          <label>Fly into
            <input value={prefs.destinations} onChange={set('destinations')} placeholder="CDG, FCO" />
            <small>One or more airports, comma-separated</small>
          </label>
          <label>Fly home from
            <input value={prefs.returnFrom} onChange={set('returnFrom')} placeholder="Same as above" />
            <small>Leave blank to return from where you landed</small>
          </label>
          <label>Leave between
            <div className="pair">
              <input type="date" value={prefs.departStart} onChange={(e) => setPrefs({ ...prefs, departStart: e.target.value, departEnd: prefs.departEnd || e.target.value })} />
              <input type="date" value={prefs.departEnd} min={prefs.departStart} onChange={set('departEnd')} />
            </div>
          </label>
          <label>Trip length (nights)
            <div className="pair">
              <input type="number" min="1" value={prefs.minNights} onChange={set('minNights')} />
              <span className="to">to</span>
              <input type="number" min={prefs.minNights} value={prefs.maxNights} onChange={set('maxNights')} />
            </div>
          </label>
          <label>Travelers & budget
            <div className="pair">
              <select value={prefs.adults} onChange={set('adults')}>
                {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} {n === 1 ? 'adult' : 'adults'}</option>)}
              </select>
              <input type="number" min="0" placeholder="Budget (optional)" value={prefs.budget} onChange={set('budget')} />
            </div>
          </label>
        </div>
        <div className="panel-foot">
          <span className={`search-count ${tooMany ? 'bad' : ''}`}>
            {searches > 0 && (tooMany
              ? `${searches} searches. Narrow it to 60 or fewer`
              : `${searches} flight searches`)}
          </span>
          <button className="primary" onClick={runPlan} disabled={loading || !ready}>
            {loading ? 'Searching every combination…' : 'Find cheapest trips'}
          </button>
        </div>
      </div>

      {error && <p className="error">{error}</p>}

      {plan && (
        plan.trips.length === 0 ? (
          <p className="empty-state">No complete trips found for those cities and dates. Try a wider window.</p>
        ) : (
          <>
            <TripCard trip={plan.trips[0]} best bestLabel={plan.ranked_by === 'score' ? 'Best pick' : 'Cheapest'} />

            <div className="ai-box">
              {!advice && (
                <button className="secondary" onClick={askAI} disabled={adviceLoading}>
                  {adviceLoading ? 'Thinking…' : '✨ Ask AI which trip to pick'}
                </button>
              )}
              {advice && (<><h2>AI recommendation</h2><p className="advice">{advice}</p></>)}
            </div>

            {routes.length > 1 && (
              <div className="routes">
                {routes.map((t) => (
                  <div key={`${t.destination}${t.return_from}`} className="route-chip">
                    <span>{t.destination} → {t.return_from}</span>
                    <strong>from {money(t.total, t.currency)}</strong>
                  </div>
                ))}
              </div>
            )}

            {grid && (grid.departDates.length > 1 || grid.nightsList.length > 1) && (
              <PriceGrid trips={plan.trips} {...grid} selected={cellFilter} onSelect={setCellFilter} />
            )}

            <div className="list-head">
              <h2>All options</h2>
              {plan.request.budget && (
                <label className="toggle">
                  <input type="checkbox" checked={onlyBudget} onChange={(e) => setOnlyBudget(e.target.checked)} />
                  Only within budget
                </label>
              )}
              {cellFilter && <button className="link" onClick={() => setCellFilter(null)}>Clear date filter</button>}
            </div>
            {shown.map((t) => (
              <TripCard key={`${t.destination}${t.return_from}${t.depart_date}${t.nights}`} trip={t} />
            ))}
            <p className="hint">
              {plan.trips.length} combinations from {plan.searched} searches, sorted by {plan.ranked_by === 'score' ? 'price plus your ranking penalties (search.yaml)' : 'price'}. Totals add up two one-way fares for all travelers.
              {plan.errors.length > 0 && ` ${plan.errors.length} searches failed and were skipped.`}
            </p>
          </>
        )
      )}
    </>
  )
}

function SingleSearch() {
  const [form, setForm] = useState({ origin: '', destination: '', date: '', adults: 1 })
  const [results, setResults] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)

  const searchFlights = async () => {
    setLoading(true); setError(null); setResults([])
    try {
      const res = await fetch(`/api/flights/search?${new URLSearchParams(form)}`)
      const data = await res.json()
      if (!res.ok) throw new Error(data.detail || 'Search failed')
      setResults(data)
    } catch (e) { setError(e.message) }
    finally { setLoading(false) }
  }

  return (
    <>
      <div className="panel search-form">
        <input placeholder="From (e.g. LHR)" value={form.origin} onChange={(e) => setForm({ ...form, origin: e.target.value.toUpperCase() })} />
        <input placeholder="To (e.g. JFK)" value={form.destination} onChange={(e) => setForm({ ...form, destination: e.target.value.toUpperCase() })} />
        <input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
        <select value={form.adults} onChange={(e) => setForm({ ...form, adults: e.target.value })}>
          {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} {n === 1 ? 'adult' : 'adults'}</option>)}
        </select>
        <button className="primary" onClick={searchFlights} disabled={loading || !form.origin || !form.destination || !form.date}>
          {loading ? 'Searching…' : 'Search'}
        </button>
      </div>
      {error && <p className="error">{error}</p>}
      {results.map((f) => (
        <div key={f.id} className="trip-card">
          <div className="trip-head">
            <div>
              <h3>{formatTime(f.departure)} → {formatTime(f.arrival)}</h3>
              <p className="trip-sub">{f.airline} · {formatDuration(f.duration)} · {stopsLabel(f.stops)}</p>
            </div>
            <div className="trip-total">{money(Number(f.price), f.currency)}</div>
          </div>
        </div>
      ))}
    </>
  )
}

export default function App() {
  const [mode, setMode] = useState('plan')
  return (
    <div className="app">
      <header>
        <h1>Trip Planner</h1>
        <p className="tagline">Pick your home airport, where you want to land and where you want to fly home from. We'll find the cheapest dates.</p>
      </header>
      <div className="tabs">
        <button className={mode === 'plan' ? 'tab active' : 'tab'} onClick={() => setMode('plan')}>Plan a trip</button>
        <button className={mode === 'single' ? 'tab active' : 'tab'} onClick={() => setMode('single')}>Single flight</button>
      </div>
      {mode === 'plan' ? <Planner /> : <SingleSearch />}
    </div>
  )
}
