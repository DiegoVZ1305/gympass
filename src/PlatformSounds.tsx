import { useEffect, useRef, useState } from 'react';
import {
  readerVoices,
  replaceableSounds,
  singleMoment,
  soundIdPattern,
  soundMomentLabels,
  soundMoments,
  soundSlug,
  uploadedVoiceId,
  type SoundCatalog,
  type SoundMoment,
} from '../lib/access-feedback';
import { api, uploadSound } from './api';
import { Empty, Field, Form, Modal } from './ui';
import { forgetSoundCatalog } from './sound-catalog';
import { forgetSoundBuffers } from './feedback';
import { CheckCircle2, Plus, RotateCcw, Trash2, Upload, Volume2 } from './icons';
import './styles/platform-sounds.css';

type Clip = { moment: string; bytes: number; content_type: string; updated_at: string };
type Sound = {
  id: string;
  kind: 'voice' | 'effect';
  name: string;
  gender: 'female' | 'male';
  clips: Clip[];
  created_at: string;
  updated_at: string;
  created_by: string;
};

const kilobytes = (bytes: number) => (bytes < 1024 * 1024 ? Math.max(1, Math.round(bytes / 1024)) + ' KB' : (bytes / (1024 * 1024)).toFixed(1) + ' MB');
const accept = 'audio/mpeg,audio/wav,audio/ogg,audio/mp4,audio/webm,.mp3,.wav,.ogg,.m4a,.webm';

/** Reproduce un audio del servidor sin pasar por el motor de avisos, que es de un solo canal. */
function useClipPlayer() {
  const player = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState('');
  useEffect(() => () => player.current?.pause(), []);
  const play = (key: string, url: string) => {
    player.current?.pause();
    if (playing === key) {
      setPlaying('');
      return;
    }
    // La URL no cambia al reemplazar un audio: el parámetro evita oír la toma anterior en caché.
    const audio = new Audio(url + '?t=' + Date.now());
    player.current = audio;
    setPlaying(key);
    audio.addEventListener('ended', () => setPlaying((current) => (current === key ? '' : current)));
    audio.addEventListener('error', () => setPlaying((current) => (current === key ? '' : current)));
    void audio.play().catch(() => setPlaying(''));
  };
  return { playing, play };
}

export default function PlatformSounds() {
  const [sounds, setSounds] = useState<Sound[] | null>(null);
  const [catalog, setCatalog] = useState<SoundCatalog | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Sound | null>(null);
  const [removing, setRemoving] = useState<Sound | null>(null);
  const { playing, play } = useClipPlayer();

  const refresh = async () => {
    const result = await api<{ sounds: Sound[]; catalog: SoundCatalog }>('platform/sounds');
    setSounds(result.sounds);
    setCatalog(result.catalog);
    // Lo que se acaba de subir tiene que oírse aquí mismo, no tras recargar la página.
    forgetSoundBuffers();
    await forgetSoundCatalog();
  };

  useEffect(() => {
    refresh().catch((cause) => setError((cause as Error).message));
  }, []);

  const run = async (key: string, work: () => Promise<void>, done: string) => {
    setError('');
    setNotice('');
    setBusy(key);
    try {
      await work();
      await refresh();
      setNotice(done);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy('');
    }
  };

  const subir = (sound: Sound, moment: string, file: File) =>
    run(
      sound.id + '/' + moment,
      async () => {
        if (!file.size) throw Error('El archivo está vacío.');
        await uploadSound('platform/sounds/' + encodeURIComponent(sound.id) + '/clips/' + moment, file);
      },
      sound.kind === 'effect'
        ? `«${replaceableSounds.find((item) => item.id === sound.id)?.label ?? sound.id}» quedó reemplazado en todos los gimnasios.`
        : `${sound.name}: audio de ${soundMomentLabels[moment as SoundMoment].toLowerCase()} publicado.`,
    );

  const voices = (sounds ?? []).filter((sound) => sound.kind === 'voice');
  const effects = new Map((sounds ?? []).filter((sound) => sound.kind === 'effect').map((sound) => [sound.id, sound]));
  const usable = (sound: Sound) => sound.clips.some((clip) => clip.moment === 'entrada') && sound.clips.some((clip) => clip.moment === 'denegado');

  return (
    <section className="panel padded platform-sounds">
      <header className="sounds-heading">
        <div>
          <h2>Avisos de acceso</h2>
          <p className="helper">
            Lo que suena en el lector cuando alguien entra, sale o es rechazado. Las voces que subas aquí aparecen en
            «Avisos de acceso» de cada gimnasio, junto a las {readerVoices.length} que vienen con la aplicación. Se
            guardan fuera del código, así que un despliegue no las borra.
          </p>
        </div>
        <button className="btn primary" onClick={() => { setNotice(''); setError(''); setCreating(true); }}>
          <Plus size={16} aria-hidden="true" />
          Nueva voz
        </button>
      </header>

      {error && <p role="alert" className="error-message">{error}</p>}
      {notice && <p role="status" className="platform-notice">{notice}</p>}

      <h3 className="sounds-subtitulo">Voces subidas</h3>
      {!sounds ? (
        <p className="helper">Cargando…</p>
      ) : !voices.length ? (
        <Empty
          title="Todavía no hay voces subidas"
          text="Crea una voz, súbele los audios de entrada y de acceso denegado, y los gimnasios podrán elegirla."
        />
      ) : (
        <div className="sounds-list">
          {voices.map((sound) => {
            const completa = usable(sound);
            const predeterminada = catalog?.default_voice === uploadedVoiceId(sound.id);
            return (
              <article className={'sound-card' + (completa ? '' : ' incompleta')} key={sound.id}>
                <header>
                  <h4>
                    <Volume2 size={18} aria-hidden="true" /> {sound.name}
                    <span className="sound-gender">{sound.gender === 'female' ? 'mujer' : 'hombre'}</span>
                    {predeterminada && (
                      <span className="sound-default">
                        <CheckCircle2 size={14} aria-hidden="true" /> Predeterminada
                      </span>
                    )}
                  </h4>
                  <p className="helper">
                    {sound.id}
                    {sound.created_by && ' · subida por ' + sound.created_by}
                    {' · '}
                    {new Date(sound.created_at).toLocaleDateString('es-BO')}
                  </p>
                </header>
                {!completa && (
                  <p className="helper sound-warning">
                    Sin los audios de entrada y de acceso denegado la voz no se ofrece a los gimnasios.
                  </p>
                )}
                <ul className="sound-clips">
                  {soundMoments.map((moment) => {
                    const clip = sound.clips.find((item) => item.moment === moment);
                    const key = sound.id + '/' + moment;
                    return (
                      <li key={moment}>
                        <div>
                          <strong>{soundMomentLabels[moment]}</strong>
                          <span className="helper">
                            {clip
                              ? kilobytes(clip.bytes) + ' · ' + new Date(clip.updated_at).toLocaleDateString('es-BO')
                              : moment === 'salida'
                                ? 'Sin subir: la salida se anuncia con el aviso de entrada.'
                                : 'Sin subir.'}
                          </span>
                        </div>
                        <div className="sound-clip-actions">
                          {clip && (
                            <button
                              type="button"
                              className="btn secondary"
                              onClick={() => play(key, '/sonidos/' + sound.id + '/' + moment)}
                            >
                              {playing === key ? 'Detener' : 'Escuchar'}
                            </button>
                          )}
                          <label className={'btn secondary image-upload' + (busy ? ' disabled' : '')}>
                            <Upload size={16} aria-hidden="true" />
                            {clip ? 'Reemplazar' : 'Subir'}
                            <input
                              type="file"
                              accept={accept}
                              disabled={!!busy}
                              onChange={(event) => {
                                const file = event.target.files?.[0];
                                event.target.value = '';
                                if (file) void subir(sound, moment, file);
                              }}
                            />
                          </label>
                          {clip && moment === 'salida' && (
                            <button
                              type="button"
                              className="btn secondary"
                              disabled={!!busy}
                              onClick={() =>
                                void run(
                                  key,
                                  () => api('platform/sounds/' + encodeURIComponent(sound.id) + '/clips/' + moment, 'DELETE'),
                                  `${sound.name} vuelve a anunciar la salida con el aviso de entrada.`,
                                )
                              }
                            >
                              <Trash2 size={16} aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
                <footer className="sound-card-actions">
                  <button type="button" className="btn secondary" disabled={!!busy} onClick={() => setEditing(sound)}>
                    Cambiar nombre
                  </button>
                  <button
                    type="button"
                    className="btn secondary"
                    disabled={!!busy || !completa || predeterminada}
                    onClick={() =>
                      void run(
                        'default',
                        () => api('platform/sounds/default', 'PUT', { voice: uploadedVoiceId(sound.id) }),
                        `${sound.name} es la voz que tomarán los equipos nuevos.`,
                      )
                    }
                  >
                    Usar por defecto
                  </button>
                  <button type="button" className="btn secondary danger" disabled={!!busy} onClick={() => setRemoving(sound)}>
                    <Trash2 size={16} aria-hidden="true" />
                    Quitar
                  </button>
                </footer>
              </article>
            );
          })}
        </div>
      )}

      {catalog?.default_voice && (
        <p className="helper sounds-default-note">
          <span>Un equipo recién instalado arranca con la voz predeterminada; quien ya eligió otra cosa la conserva.</span>
          <button
            type="button"
            className="btn secondary"
            disabled={!!busy}
            onClick={() =>
              void run('default', () => api('platform/sounds/default', 'PUT', { voice: '' }), 'Los equipos nuevos vuelven a arrancar con los audios de la aplicación.')
            }
          >
            Quitar la predeterminada
          </button>
        </p>
      )}

      <h3 className="sounds-subtitulo">Audios que trae la aplicación</h3>
      <p className="helper">
        Los beeps y las dos grabaciones genéricas. Si subes uno encima, suena el tuyo en todos los gimnasios que
        tengan ese aviso elegido; al quitarlo vuelve el original sin tener que recompilar.
      </p>
      <div className="sounds-effects">
        {replaceableSounds.map((item) => {
          const sound = effects.get(item.id);
          const clip = sound?.clips.find((entry) => entry.moment === singleMoment);
          const key = item.id + '/' + singleMoment;
          return (
            <article className={'sound-effect' + (clip ? ' reemplazado' : '')} key={item.id}>
              <h4>{item.label}</h4>
              <p className="helper">
                {clip
                  ? 'Reemplazado · ' + kilobytes(clip.bytes) + ' · ' + new Date(clip.updated_at).toLocaleDateString('es-BO')
                  : 'El que trae la aplicación.'}
              </p>
              <div className="sound-clip-actions">
                <button
                  type="button"
                  className="btn secondary"
                  onClick={() => play(key, clip ? '/sonidos/' + item.id + '/' + singleMoment : '/sounds/' + item.id + '.wav')}
                >
                  {playing === key ? 'Detener' : 'Escuchar'}
                </button>
                <label className={'btn secondary image-upload' + (busy ? ' disabled' : '')}>
                  <Upload size={16} aria-hidden="true" />
                  {clip ? 'Reemplazar' : 'Subir el mío'}
                  <input
                    type="file"
                    accept={accept}
                    disabled={!!busy}
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      event.target.value = '';
                      if (file)
                        void subir({ id: item.id, kind: 'effect', name: item.label, gender: 'female', clips: [], created_at: '', updated_at: '', created_by: '' }, singleMoment, file);
                    }}
                  />
                </label>
                {clip && (
                  <button
                    type="button"
                    className="btn secondary"
                    disabled={!!busy}
                    onClick={() =>
                      void run(
                        key,
                        () => api('platform/sounds/' + encodeURIComponent(item.id), 'DELETE'),
                        `«${item.label}» vuelve a ser el de la aplicación.`,
                      )
                    }
                  >
                    <RotateCcw size={16} aria-hidden="true" />
                    Restaurar
                  </button>
                )}
              </div>
            </article>
          );
        })}
      </div>

      <p className="helper sounds-note">
        Cada audio admite hasta 4 MB en MP3, WAV, OGG, M4A o WebM. Un aviso de dos segundos pesa unos 30 KB: lo corto
        se oye mejor en la puerta. Las voces subidas llegan a la página y a la copia de escritorio mientras esté
        vinculada con el servidor, que las guarda para seguir sonando si se corta la conexión. En modo local
        independiente, y en la copia del teléfono, suenan las {readerVoices.length} que vienen con la aplicación.
      </p>

      {creating && (
        <Modal title="Nueva voz" onClose={() => setCreating(false)}>
          <p className="helper">
            Primero se crea la ficha y después se le suben los audios. Hace falta al menos el de entrada y el de
            acceso denegado; el de salida es opcional.
          </p>
          <Form
            label="Crear voz"
            onCancel={() => setCreating(false)}
            onSubmit={async (form) => {
              const name = String(form.get('name') || '').trim();
              const id = soundSlug(String(form.get('id') || '') || name);
              if (!soundIdPattern.test(id))
                throw Error('El identificador admite minúsculas, números y guiones, hasta 40 caracteres.');
              await api('platform/sounds', 'POST', { id, name, gender: form.get('gender') });
              setCreating(false);
              setNotice(`${name} está creada. Súbele ahora sus audios.`);
              await refresh();
            }}
          >
            <Field label="Nombre" hint="Lo que verá cada gimnasio en la lista de avisos.">
              <input name="name" maxLength={60} required data-autofocus />
            </Field>
            <Field label="Identificador (opcional)" hint="Sale del nombre si lo dejas vacío. No se puede cambiar después.">
              <input name="id" maxLength={40} pattern="[a-z0-9-]+" />
            </Field>
            <Field label="Voz de">
              <select name="gender" defaultValue="female">
                <option value="female">Mujer</option>
                <option value="male">Hombre</option>
              </select>
            </Field>
          </Form>
        </Modal>
      )}

      {editing && (
        <Modal title={'Cambiar ' + editing.name} onClose={() => setEditing(null)}>
          <Form
            label="Guardar"
            onCancel={() => setEditing(null)}
            onSubmit={async (form) => {
              await api('platform/sounds/' + encodeURIComponent(editing.id), 'PATCH', {
                name: String(form.get('name') || '').trim(),
                gender: form.get('gender'),
              });
              setEditing(null);
              setNotice('Los datos de la voz quedaron guardados.');
              await refresh();
            }}
          >
            <Field label="Nombre">
              <input name="name" maxLength={60} defaultValue={editing.name} required data-autofocus />
            </Field>
            <Field label="Voz de">
              <select name="gender" defaultValue={editing.gender}>
                <option value="female">Mujer</option>
                <option value="male">Hombre</option>
              </select>
            </Field>
          </Form>
        </Modal>
      )}

      {removing && (
        <Modal title={'Quitar ' + removing.name} onClose={() => setRemoving(null)}>
          <p>
            Deja de ofrecerse a los gimnasios y sus audios se borran del servidor. Quien la tenga elegida hoy oirá el
            beep de confirmación hasta que elija otro aviso.
          </p>
          <Form
            label="Quitar del catálogo"
            onCancel={() => setRemoving(null)}
            onSubmit={async () => {
              await api('platform/sounds/' + encodeURIComponent(removing.id), 'DELETE');
              setRemoving(null);
              setNotice(removing.name + ' se quitó del catálogo.');
              await refresh();
            }}
          >
            <Field label="Voz">
              <input value={removing.name} readOnly />
            </Field>
          </Form>
        </Modal>
      )}
    </section>
  );
}
