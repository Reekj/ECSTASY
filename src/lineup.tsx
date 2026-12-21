import {useState, type PointerEvent} from 'react';

const artists = [
  {id: 'tonell', prefix: 'DR', name: 'TONELL'},
  {id: 'splax', prefix: 'DJ', name: 'SPLAX'},
] as const;

function moveArtwork(event: PointerEvent<HTMLDivElement>) {
  if (event.pointerType !== 'mouse' || !window.matchMedia('(prefers-reduced-motion: no-preference)').matches) return;
  const stage = event.currentTarget;
  const bounds = stage.getBoundingClientRect();
  stage.style.setProperty('--lineup-x', `${(event.clientX - bounds.left - bounds.width / 2) / bounds.width * 22}px`);
  stage.style.setProperty('--lineup-y', `${(event.clientY - bounds.top - bounds.height / 2) / bounds.height * 22}px`);
}

export function Lineup() {
  const [selected, setSelected] = useState<(typeof artists)[number]['id']>(artists[0].id);
  const artist = artists.find(({id}) => id === selected) ?? artists[0];

  return (
    <div className="framed-content lineup-inner">
      <div className="lineup-copy">
        <h2 id="lineup-title">THE<br /> LINEUP</h2>
        <fieldset className="lineup-roster">
          <legend className="sr-only">Choose a featured DJ</legend>
          {artists.map(({id, prefix, name}) => (
            <label className="lineup-choice" key={id}>
              <input
                className="sr-only"
                type="radio"
                name="featured-dj"
                value={id}
                checked={selected === id}
                onChange={() => setSelected(id)}
              />
              <span className="lineup-choice-face">
                <span>{prefix} {name}</span>
                <span className="lineup-arrow" aria-hidden="true">↗</span>
              </span>
            </label>
          ))}
        </fieldset>
        <a className="lineup-tickets" href="#tickets">GET TICKETS <span aria-hidden="true">↓</span></a>
      </div>
      <div
        className="lineup-stage"
        data-artist={artist.id}
        aria-hidden="true"
        onPointerMove={moveArtwork}
        onPointerLeave={({currentTarget}) => {
          currentTarget.style.removeProperty('--lineup-x');
          currentTarget.style.removeProperty('--lineup-y');
        }}
      >
        <div className="lineup-poster" key={artist.id}>
          <div className="lineup-disc"><i /><i /><i /><i /><i /></div>
          <div className="lineup-poster-name">
            <span>{artist.prefix}</span>
            <strong>{artist.name}</strong>
          </div>
        </div>
      </div>
    </div>
  );
}
