import { useMemo, useState } from 'react'
import { city, country } from './airports'
import './App.css'

const formatTime = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
const formatDuration = (d) => d.replace('PT', '').replace('H', 'h ').replace('M', 'm').toLowerCase()
const formatDate = (s) => new Date(s + 'T12:00:00').toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })
const formatDay = (s) => new Date(s + 'T12:00:00').toLocaleDateString([], { day: 'numeric' })
const formatMonth = (s) => new Date(s + 'T12:00:00').toLocaleDateString([], { month: 'short' })
const formatWeekday = (s) => new Date(s + 'T12:00:00').toLocaleDateString([], { weekday: 'short' })
const money = (n, cur = 'USD') => new Intl.NumberFormat([], { style: 'currency', currency: cur, maximumFractionDigits: 0 }).format(n)
const stopsLabel = (n) => (n === 0 ? 'Nonstop' : `${n} stop${n > 1 ? 's' : ''}`)
const splitCodes = (s) => s.split(/[,\s]+/).map((c) => c.trim().toUpperCase()).filter(Boolean)
const cityList = (s) => splitCodes(s).map(city).join(' · ')

function addDays(iso, days) {
  const d = new Date(iso + 'T12:00:00')
  d.setDate(d.getDate() + days)
  return d.toISOString().slice(0, 10)
}

function cityPairs(p) {
  const dests = splitCodes(p.destinations)
  const rets = splitCodes(p.returnFrom)
  return dests.flatMap((d) => (rets.length ? rets : [d]).map((r) => [d, r]))
}

const hasMiddleFlight = (p) => cityPairs(p).some(([d, r]) => d !== r)

// Mirrors the backend: outbound + middle + homeward searches, de-duplicated.
function estimateSearches(p) {
  const pairs = cityPairs(p)
  if (!p.departStart || !p.departEnd || !pairs.length) return 0
  const days = Math.round((new Date(p.departEnd) - new Date(p.departStart)) / 86400000) + 1
  if (days < 1) return 0
  const minN = Number(p.minNights), maxN = Number(p.maxNights), mid = Number(p.middleNights)
  const legs = new Set()
  for (let i = 0; i < days; i++) {
    for (const [d, r] of pairs) {
      legs.add(`out|${d}|${i}`)
      if (d !== r) legs.add(`mid|${d}|${r}|${i + mid}`)
      for (let n = minN; n <= maxN; n++) {
        if (d === r || n > mid) legs.add(`ret|${r}|${i + n}`)
      }
    }
  }
  return legs.size
}

/* ---------- Decorative ---------- */

function HeroArt() {
  return (
    <svg className="hero-art" viewBox="0 0 400 300" aria-hidden="true">
      <circle cx="270" cy="150" r="92" className="art-sun" />
      <g className="art-waves">
        <path d="M20 214 Q 70 204 120 214 T 220 214 T 320 214 T 420 214" />
        <path d="M0 236 Q 50 226 100 236 T 200 236 T 300 236 T 400 236" />
        <path d="M30 258 Q 80 248 130 258 T 230 258 T 330 258 T 430 258" />
      </g>
      <path d="M40 200 C 110 70, 250 40, 360 96" className="art-route" />
      <circle cx="40" cy="200" r="6" className="art-pin" />
      <g transform="translate(360 96) rotate(24)" className="art-plane">
        <path d="M-14 0 L 12 0 M 2 0 L -6 -10 M 2 0 L -6 10 M -12 0 L -16 -5 M -12 0 L -16 5" />
      </g>
    </svg>
  )
}

function RouteStrip({ home, into, back, middleNights }) {
  const intoCodes = splitCodes(into)
  const backCodes = splitCodes(back).length ? splitCodes(back) : intoCodes
  if (!home || !intoCodes.length) return null
  const openJaw = backCodes.join() !== intoCodes.join()
  return (
    <div className="route-strip">
      <span className="stop"><b>{home}</b>{city(home)}</span>
      <span className="dash" />
      <span className="stop"><b>{intoCodes.join(' / ')}</b>{cityList(into)}</span>
      {openJaw && (
        <>
          <span className="dash middle"><span>✈ after {middleNights} night{Number(middleNights) === 1 ? '' : 's'}</span></span>
          <span className="stop"><b>{backCodes.join(' / ')}</b>{backCodes.map(city).join(' · ')}</span>
        </>
      )}
      <span className="dash" />
      <span className="stop"><b>{home}</b>home</span>
    </div>
  )
}

function Segmented({ value, onChange, options }) {
  return (
    <div className="segmented" role="radiogroup">
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value}
          className={value === o.value ? 'on' : ''} onClick={() => onChange(o.value)}>
          <span className="seg-title">{o.label}</span>
          <span className="seg-sub">{o.sub}</span>
        </button>
      ))}
    </div>
  )
}

function Comparison({ trip, pref }) {
  const alt = trip.alternative
  if (pref === 'cheapest') {
    if (trip.group) return <p className="compare good">All flights on {trip.group}. The cheapest mix is already one airline or alliance.</p>
    if (!alt) return <p className="compare">No same-airline or alliance option for these dates.</p>
    const diff = alt.total - trip.total
    return <p className="compare">Prefer one airline or alliance? <b>{alt.group}</b> for {money(alt.total, alt.currency)} {diff > 0.5 && <span className="delta">(+{money(diff, alt.currency)})</span>}</p>
  }
  if (!alt || alt.total >= trip.total - 0.5) return <p className="compare good">Also the cheapest mix, so staying on {trip.group} costs nothing extra.</p>
  return <p className="compare">Staying on <b>{trip.group}</b>. Mixing airlines would cost {money(alt.total, alt.currency)} <span className="delta save">(save {money(trip.total - alt.total, alt.currency)})</span></p>
}

/* ---------- Results ---------- */

function BoardingLeg({ label, leg }) {
  return (
    <div className="pass">
      <div className="pass-label">{label}</div>
      <div className="pass-route">
        <div><span className="code">{leg.origin}</span><span className="time">{formatTime(leg.departure)}</span></div>
        <div className="pass-line"><span>{formatDuration(leg.duration)}</span></div>
        <div className="right"><span className="code">{leg.destination}</span><span className="time">{formatTime(leg.arrival)}</span></div>
      </div>
      <div className="pass-meta">
        <span>{formatDate(leg.date)}</span>
        <span>{leg.airline}</span>
        <span className={leg.stops === 0 ? 'nonstop' : ''}>{stopsLabel(leg.stops)}</span>
        <span className="pass-price">{money(leg.price, leg.currency)}</span>
      </div>
    </div>
  )
}

function TripLegs({ trip }) {
  return (
    <>
      <BoardingLeg label="Outbound" leg={trip.outbound} />
      {trip.middle && <BoardingLeg label={`Between cities · after ${trip.middle_nights} nights`} leg={trip.middle} />}
      <BoardingLeg label="Homeward" leg={trip.inbound} />
    </>
  )
}

function FeatureTrip({ trip, label, travelers = 1, pref }) {
  const openJaw = trip.destination !== trip.return_from
  return (
    <article className="feature">
      <div className="feature-copy">
        <p className="kicker">{label}</p>
        <h2 className="feature-title">
          {city(trip.destination)}
          {openJaw && <em> &amp; home from {city(trip.return_from)}</em>}
        </h2>
        <p className="feature-sub">
          {country(trip.destination) && <>{country(trip.destination)} · </>}
          {formatDate(trip.depart_date)} – {formatDate(trip.return_date)} · {trip.nights} nights
        </p>
        {trip.group && <p className="tag group">{trip.group}</p>}
        {!trip.within_budget && <p className="tag warn">Over your budget</p>}
      </div>
      <div className="stamp">
        <span className="stamp-label">Total</span>
        <span className="stamp-price">{money(trip.total, trip.currency)}</span>
        <span className="stamp-label">{travelers === 1 ? '1 traveler' : `${travelers} travelers`}</span>
      </div>
      <div className={`feature-legs ${trip.middle ? 'three' : ''}`}>
        <TripLegs trip={trip} />
      </div>
      <div className="feature-compare"><Comparison trip={trip} pref={pref} /></div>
    </article>
  )
}

function TripRow({ trip, rank, pref }) {
  const [open, setOpen] = useState(false)
  const openJaw = trip.destination !== trip.return_from
  return (
    <article className={`ticket ${trip.within_budget ? '' : 'over'} ${open ? 'open' : ''}`}>
      <button className="ticket-main" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="ticket-rank">{String(rank).padStart(2, '0')}</span>
        <span className="ticket-place">
          <span className="ticket-city">{city(trip.destination)}{openJaw && <em> → {city(trip.return_from)}</em>}</span>
          <span className="ticket-dates">
            {formatDate(trip.depart_date)} – {formatDate(trip.return_date)} · {trip.nights} nights
            {trip.middle && <> · {trip.middle_nights} in {city(trip.destination)}</>}
          </span>
        </span>
        <span className="ticket-stops">
          {(() => {
            const fl = [trip.outbound, trip.middle, trip.inbound].filter(Boolean)
            const stops = fl.reduce((s, f) => s + f.stops, 0)
            return <>
              {stops === 0 ? `${fl.length} nonstop flights` : `${fl.length} flights · ${stops} stop${stops > 1 ? 's' : ''}`}
              {trip.group && <span className="mini-tag">{trip.group}</span>}
            </>
          })()}
        </span>
        <span className="ticket-price">{money(trip.total, trip.currency)}</span>
        <span className="ticket-chev" aria-hidden="true">›</span>
      </button>
      {open && (
        <div className="ticket-detail">
          <div className={`ticket-legs ${trip.middle ? 'three' : ''}`}>
            <TripLegs trip={trip} />
          </div>
          <Comparison trip={trip} pref={pref} />
        </div>
      )}
    </article>
  )
}

function PriceCalendar({ trips, departDates, nightsList, selected, onSelect }) {
  const cell = {}
  for (const t of trips) {
    const k = `${t.depart_date}|${t.nights}`
    if (!cell[k] || t.total < cell[k].total) cell[k] = t
  }
  const values = Object.values(cell).map((t) => t.total)
  const min = Math.min(...values)
  const max = Math.max(...values)
  const tier = (v) => {
    if (v === min) return 't0'
    const l = max === min ? 0 : (v - min) / (max - min)
    return l < 0.25 ? 't1' : l < 0.5 ? 't2' : l < 0.75 ? 't3' : 't4'
  }

  return (
    <section className="section">
      <header className="section-head">
        <p className="kicker">The calendar</p>
        <h2>When to go</h2>
        <p className="section-note">Cheapest round trip for each departure day and length of stay. Tap a price to see those trips.</p>
      </header>
      <div className="calendar-wrap">
        <table className="calendar">
          <thead>
            <tr>
              <th className="corner">Leave<span>Nights →</span></th>
              {nightsList.map((n) => <th key={n} className="nights">{n}</th>)}
            </tr>
          </thead>
          <tbody>
            {departDates.map((d) => (
              <tr key={d}>
                <th className="day">
                  <span className="dow">{formatWeekday(d)}</span>
                  <span className="dnum">{formatDay(d)}</span>
                  <span className="mon">{formatMonth(d)}</span>
                </th>
                {nightsList.map((n) => {
                  const k = `${d}|${n}`
                  const t = cell[k]
                  if (!t) return <td key={n}><span className="cell none">—</span></td>
                  return (
                    <td key={n}>
                      <button
                        className={`cell ${tier(t.total)} ${selected === k ? 'selected' : ''}`}
                        onClick={() => onSelect(selected === k ? null : k)}
                        title={`${city(t.destination)} → ${city(t.return_from)}`}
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
      </div>
      <div className="legend">
        <span>Cheaper</span>
        {['t0', 't1', 't2', 't3', 't4'].map((t) => <i key={t} className={`swatch ${t}`} />)}
        <span>Pricier</span>
      </div>
    </section>
  )
}

/* ---------- Planner ---------- */

function Field({ label, hint, children, wide }) {
  return (
    <label className={`field ${wide ? 'wide' : ''}`}>
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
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
    middleNights: 3,
    airlinePref: 'cheapest',
  })
  const [plan, setPlan] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [onlyBudget, setOnlyBudget] = useState(false)
  const [cellFilter, setCellFilter] = useState(null)
  const [advice, setAdvice] = useState(null)
  const [adviceLoading, setAdviceLoading] = useState(false)

  const set = (field) => (e) => setPrefs({ ...prefs, [field]: e.target.value })
  const setUpper = (field) => (e) => setPrefs({ ...prefs, [field]: e.target.value.toUpperCase() })
  const searches = estimateSearches(prefs)
  const tooMany = searches > 60
  const middle = hasMiddleFlight(prefs)
  const middleOk = !middle || (Number(prefs.middleNights) >= 1 && Number(prefs.middleNights) < Number(prefs.maxNights))
  const ready = prefs.home && splitCodes(prefs.destinations).length && prefs.departStart && prefs.departEnd && !tooMany && middleOk

  const runPlan = async (e) => {
    e?.preventDefault()
    if (!ready) return
    setLoading(true); setError(null); setPlan(null); setAdvice(null); setCellFilter(null)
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
        middle_nights: middle ? Number(prefs.middleNights) : null,
        airline_pref: prefs.airlinePref,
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
    setAdviceLoading(true); setAdvice(null)
    try {
      const res = await fetch('/api/plan/advice', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preferences: plan.request, trips: plan.trips }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.detail || 'AI request failed')
      setAdvice({ text: data.advice, model: data.model })
    } catch (e) { setAdvice({ error: e.message }) }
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
      <form className="planner" onSubmit={runPlan}>
        <fieldset>
          <legend><span className="num">01</span> The route</legend>
          <div className="fields three">
            <Field label="Leaving from" hint={city(prefs.home) !== prefs.home ? city(prefs.home) : 'Airport code, e.g. JFK'}>
              <input className="code-input" value={prefs.home} onChange={setUpper('home')} placeholder="JFK" maxLength={3} />
            </Field>
            <Field label="Landing in" hint={cityList(prefs.destinations) || 'One or more, comma-separated'}>
              <input className="code-input" value={prefs.destinations} onChange={setUpper('destinations')} placeholder="CDG, FCO" />
            </Field>
            <Field label="Flying home from" hint={cityList(prefs.returnFrom) || 'Blank = same city you land in'}>
              <input className="code-input" value={prefs.returnFrom} onChange={setUpper('returnFrom')} placeholder="Same as landing" />
            </Field>
          </div>
          <RouteStrip home={prefs.home} into={prefs.destinations} back={prefs.returnFrom} middleNights={prefs.middleNights} />

          <div className="between">
            {middle && (
              <Field label="Nights in first city" hint={middleOk ? `then fly on to ${cityList(prefs.returnFrom)}` : `Must be less than ${prefs.maxNights}`}>
                <input type="number" min="1" max={Number(prefs.maxNights) - 1} value={prefs.middleNights} onChange={set('middleNights')} />
              </Field>
            )}
            <div className="field">
              <span className="field-label">{middle ? 'Airlines for all three flights' : 'Airlines'}</span>
              <Segmented
                value={prefs.airlinePref}
                onChange={(v) => setPrefs({ ...prefs, airlinePref: v })}
                options={[
                  { value: 'cheapest', label: 'Cheapest mix', sub: 'Any airline, lowest price per flight' },
                  { value: 'partners', label: 'Same airline or partners', sub: 'One airline or alliance: miles, simpler rebooking' },
                ]}
              />
            </div>
          </div>
        </fieldset>

        <fieldset>
          <legend><span className="num">02</span> The dates</legend>
          <div className="fields three">
            <Field label="Earliest departure">
              <input type="date" value={prefs.departStart}
                onChange={(e) => setPrefs({ ...prefs, departStart: e.target.value, departEnd: prefs.departEnd || e.target.value })} />
            </Field>
            <Field label="Latest departure">
              <input type="date" value={prefs.departEnd} min={prefs.departStart} onChange={set('departEnd')} />
            </Field>
            <Field label="Length of stay" hint="nights">
              <div className="range">
                <input type="number" min="1" value={prefs.minNights} onChange={set('minNights')} aria-label="Minimum nights" />
                <span>to</span>
                <input type="number" min={prefs.minNights} value={prefs.maxNights} onChange={set('maxNights')} aria-label="Maximum nights" />
              </div>
            </Field>
          </div>
        </fieldset>

        <fieldset>
          <legend><span className="num">03</span> The details</legend>
          <div className="fields three">
            <Field label="Travelers">
              <select value={prefs.adults} onChange={set('adults')}>
                {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} {n === 1 ? 'adult' : 'adults'}</option>)}
              </select>
            </Field>
            <Field label="Budget" hint="Optional, total for everyone">
              <div className="money-input">
                <span>$</span>
                <input type="number" min="0" placeholder="—" value={prefs.budget} onChange={set('budget')} />
              </div>
            </Field>
            <div className="submit-cell">
              <button className="btn-primary" type="submit" disabled={loading || !ready}>
                {loading ? 'Searching…' : 'Find my trip'}
                {!loading && <span aria-hidden="true">→</span>}
              </button>
              <span className={`search-count ${tooMany ? 'bad' : ''}`}>
                {searches > 0 && (tooMany ? `${searches} searches. Narrow it to 60 or fewer` : `${searches} flights to compare`)}
              </span>
            </div>
          </div>
        </fieldset>
      </form>

      {loading && (
        <div className="loading" role="status">
          <div className="loading-track"><span className="loading-plane">✈</span></div>
          <p>Comparing {searches} flights across every date combination…</p>
        </div>
      )}

      {error && <p className="error">{error}</p>}

      {plan && plan.trips.length === 0 && (
        <p className="empty">No complete trips for those cities and dates. Try widening the window or adding a city.</p>
      )}

      {plan && plan.trips.length > 0 && (
        <div className="results">
          <FeatureTrip trip={plan.trips[0]} label={plan.ranked_by === 'score' ? 'Our top pick' : plan.airline_pref === 'partners' ? 'Cheapest on one airline or alliance' : 'The cheapest way to go'} travelers={plan.request.adults} pref={plan.airline_pref} />

          <aside className="editors-note">
            <p className="kicker">Second opinion</p>
            {!advice && (
              <>
                <p className="note-lede">Not sure the cheapest is the best? Let AI weigh price against stops, timing and trip length.</p>
                <button className="btn-ghost" onClick={askAI} disabled={adviceLoading}>
                  {adviceLoading ? 'Reading the options…' : 'Ask for a recommendation'}
                </button>
              </>
            )}
            {advice?.text && (
              <>
                <p className="note-body">{advice.text}</p>
                <p className="note-sig">Written by {advice.model}</p>
              </>
            )}
            {advice?.error && (
              <>
                <p className="error">Couldn't get a recommendation: {advice.error}</p>
                <button className="btn-ghost" onClick={askAI}>Try again</button>
              </>
            )}
          </aside>

          {routes.length > 1 && (
            <section className="section">
              <header className="section-head">
                <p className="kicker">By route</p>
                <h2>Which way round</h2>
              </header>
              <div className="routes">
                {routes.map((t, i) => (
                  <div key={`${t.destination}${t.return_from}`} className={`route-card ${i === 0 ? 'best' : ''}`}>
                    <span className="route-cities">
                      {city(t.destination)}
                      <em>{t.destination === t.return_from ? ' and back' : ` → ${city(t.return_from)}`}</em>
                    </span>
                    <span className="route-price">from {money(t.total, t.currency)}</span>
                  </div>
                ))}
              </div>
            </section>
          )}

          {grid && (grid.departDates.length > 1 || grid.nightsList.length > 1) && (
            <PriceCalendar trips={plan.trips} {...grid} selected={cellFilter} onSelect={setCellFilter} />
          )}

          <section className="section">
            <header className="section-head row">
              <div>
                <p className="kicker">Every option</p>
                <h2>All itineraries</h2>
              </div>
              <div className="list-tools">
                {plan.request.budget && (
                  <label className="toggle">
                    <input type="checkbox" checked={onlyBudget} onChange={(e) => setOnlyBudget(e.target.checked)} />
                    Within budget only
                  </label>
                )}
                {cellFilter && <button className="btn-link" onClick={() => setCellFilter(null)}>Show all dates</button>}
              </div>
            </header>
            <div className="tickets">
              {shown.map((t, i) => (
                <TripRow key={`${t.destination}${t.return_from}${t.depart_date}${t.nights}`} trip={t} rank={i + 1} pref={plan.airline_pref} />
              ))}
            </div>
            <p className="fineprint">
              {plan.trips.length} combinations from {plan.searched} searches, sorted by {plan.ranked_by === 'score' ? 'price plus your ranking preferences' : 'price'}.
              Totals are the one-way fares added together, for all travelers.
              {plan.no_partner_match > 0 && ` ${plan.no_partner_match} date combinations had no single airline or alliance covering every flight and were left out.`}
              {plan.errors.length > 0 && ` ${plan.errors.length} searches failed and were skipped.`}
            </p>
          </section>
        </div>
      )}
    </>
  )
}

/* ---------- Single flight ---------- */

function SingleSearch() {
  const [form, setForm] = useState({ origin: '', destination: '', date: '', adults: 1 })
  const [results, setResults] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)

  const searchFlights = async (e) => {
    e.preventDefault()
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
      <form className="planner" onSubmit={searchFlights}>
        <fieldset>
          <legend><span className="num">01</span> One-way flight</legend>
          <div className="fields four">
            <Field label="From" hint={city(form.origin) !== form.origin ? city(form.origin) : ' '}>
              <input className="code-input" placeholder="LHR" maxLength={3} value={form.origin} onChange={(e) => setForm({ ...form, origin: e.target.value.toUpperCase() })} />
            </Field>
            <Field label="To" hint={city(form.destination) !== form.destination ? city(form.destination) : ' '}>
              <input className="code-input" placeholder="JFK" maxLength={3} value={form.destination} onChange={(e) => setForm({ ...form, destination: e.target.value.toUpperCase() })} />
            </Field>
            <Field label="Date" hint=" ">
              <input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
            </Field>
            <Field label="Travelers" hint=" ">
              <select value={form.adults} onChange={(e) => setForm({ ...form, adults: e.target.value })}>
                {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} {n === 1 ? 'adult' : 'adults'}</option>)}
              </select>
            </Field>
          </div>
          <div className="submit-row">
            <button className="btn-primary" type="submit" disabled={loading || !form.origin || !form.destination || !form.date}>
              {loading ? 'Searching…' : 'Search flights'} {!loading && <span aria-hidden="true">→</span>}
            </button>
          </div>
        </fieldset>
      </form>
      {error && <p className="error">{error}</p>}
      {results.length > 0 && (
        <div className="tickets">
          {results.map((f) => (
            <BoardingLeg key={f.id} label={f.airline} leg={{ ...f, origin: form.origin, destination: form.destination, date: form.date }} />
          ))}
        </div>
      )}
    </>
  )
}

/* ---------- Multi-city (AI agent) ---------- */

function MultiCity() {
  const [legs, setLegs] = useState([
    { origin: 'JFK', destination: 'CDG', date: '' },
    { origin: 'CDG', destination: 'AMS', date: '' },
    { origin: 'AMS', destination: 'JFK', date: '' },
  ])
  const [adults, setAdults] = useState(1)
  const [result, setResult] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)

  const updateLeg = (i, field, value) =>
    setLegs(legs.map((l, idx) => (idx === i ? { ...l, [field]: field === 'date' ? value : value.toUpperCase() } : l)))
  const addLeg = () => {
    const last = legs[legs.length - 1]
    setLegs([...legs, { origin: last?.destination || '', destination: '', date: last?.date ? addDays(last.date, 3) : '' }])
  }
  const removeLeg = (i) => setLegs(legs.filter((_, idx) => idx !== i))
  const ready = legs.length > 0 && legs.every((l) => l.origin && l.destination && l.date)

  const run = async (e) => {
    e.preventDefault()
    if (!ready) return
    setLoading(true); setError(null); setResult(null)
    try {
      const res = await fetch('/api/agent/cheapest-trip', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ legs, adults: Number(adults) }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.detail || 'Agent failed')
      setResult(data)
    } catch (e) { setError(e.message) }
    finally { setLoading(false) }
  }

  return (
    <>
      <form className="planner" onSubmit={run}>
        <fieldset>
          <legend><span className="num">01</span> Your legs</legend>
          <p className="section-note multi-intro">
            Add each flight of your journey. An AI agent searches every leg, compares the options and writes up the cheapest way to do the whole trip.
          </p>
          <div className="legs">
            {legs.map((leg, i) => (
              <div key={i} className="leg-row">
                <span className="leg-num">{i + 1}</span>
                <Field label="From" hint={city(leg.origin) !== leg.origin ? city(leg.origin) : ' '}>
                  <input className="code-input" maxLength={3} value={leg.origin} onChange={(e) => updateLeg(i, 'origin', e.target.value)} placeholder="JFK" />
                </Field>
                <Field label="To" hint={city(leg.destination) !== leg.destination ? city(leg.destination) : ' '}>
                  <input className="code-input" maxLength={3} value={leg.destination} onChange={(e) => updateLeg(i, 'destination', e.target.value)} placeholder="CDG" />
                </Field>
                <Field label="Date" hint=" ">
                  <input type="date" value={leg.date} onChange={(e) => updateLeg(i, 'date', e.target.value)} />
                </Field>
                <button type="button" className="leg-remove" onClick={() => removeLeg(i)} disabled={legs.length === 1} aria-label={`Remove leg ${i + 1}`}>×</button>
              </div>
            ))}
          </div>
          <button type="button" className="btn-link" onClick={addLeg}>+ Add another leg</button>
        </fieldset>
        <fieldset>
          <legend><span className="num">02</span> The details</legend>
          <div className="fields three">
            <Field label="Travelers">
              <select value={adults} onChange={(e) => setAdults(e.target.value)}>
                {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} {n === 1 ? 'adult' : 'adults'}</option>)}
              </select>
            </Field>
            <div />
            <div className="submit-cell">
              <button className="btn-primary" type="submit" disabled={loading || !ready}>
                {loading ? 'Agent is searching…' : 'Plan with AI'} {!loading && <span aria-hidden="true">→</span>}
              </button>
              <span className="search-count">Usually 30–60 seconds</span>
            </div>
          </div>
        </fieldset>
      </form>

      {loading && (
        <div className="loading" role="status">
          <div className="loading-track"><span className="loading-plane">✈</span></div>
          <p>The agent is searching {legs.length} legs and comparing fares…</p>
        </div>
      )}
      {error && <p className="error">{error}</p>}
      {result && (
        <aside className="editors-note">
          <p className="kicker">The itinerary</p>
          <p className="note-body">{result.summary}</p>
          <p className="note-sig">Planned by {result.model}</p>
        </aside>
      )}
    </>
  )
}

/* ---------- Page ---------- */

export default function App() {
  const [mode, setMode] = useState('plan')
  return (
    <div className="page">
      <header className="masthead">
        <span className="brand">Elsewhere</span>
        <nav className="nav">
          <button className={mode === 'plan' ? 'active' : ''} onClick={() => setMode('plan')}>Plan a trip</button>
          <button className={mode === 'multi' ? 'active' : ''} onClick={() => setMode('multi')}>Multi-city</button>
          <button className={mode === 'single' ? 'active' : ''} onClick={() => setMode('single')}>Single flight</button>
        </nav>
      </header>

      <section className="hero">
        <div className="hero-copy">
          <p className="kicker">The open-jaw trip planner</p>
          <h1>Land in one city. <em>Fly home from another.</em></h1>
          <p className="lede">
            Tell us where you're starting, where you'd like to arrive, and where you'd happily leave from.
            We'll check every date and route combination and show you the cheapest way to see more.
          </p>
        </div>
        <HeroArt />
      </section>

      <main>{mode === 'plan' ? <Planner /> : mode === 'multi' ? <MultiCity /> : <SingleSearch />}</main>

      <footer className="footer">Elsewhere · fares via Duffel · recommendations by Claude</footer>
    </div>
  )
}
