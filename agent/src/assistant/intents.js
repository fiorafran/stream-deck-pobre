// Asistente local por reglas (100 % offline). Traduce lenguaje natural en español a:
//   • una respuesta informativa con datos reales, o
//   • una propuesta de ACCIÓN DEL CATÁLOGO, que el servidor ejecuta con los mismos permisos/confirmaciones.
// Punto de extensión: un LLM futuro sólo podría devolver {action:{id, params}} del catálogo, nunca comandos.

const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[¿?¡!.,]/g, ' ').replace(/\s+/g, ' ').trim();
const GB = 1024 ** 3;
const fmt = (v, u = '', d = 0) => (v === null || v === undefined ? '—' : `${Number(v).toFixed(d)}${u}`);

export function resolve(text, ctx) {
  const q = norm(text);
  const s = ctx.telemetry.last;
  const say = (reply, extra = {}) => ({ reply, ...extra });
  const act = (id, params, reply) => ({ reply, action: { id, params: params ?? {} } });

  if (!q) return say('¿En qué te ayudo?');

  // ── Multimedia ──
  if (/^(pausa|pausar|para la musica|play|reproduce|reanuda|continua)/.test(q)) return act('media.playpause', {}, 'Hecho.');
  if (/(siguiente|salta|next)/.test(q) && /(cancion|tema|pista)?/.test(q) && !/abre/.test(q)) return act('media.next', {}, 'Siguiente pista.');
  if (/(anterior|atras|previous)/.test(q)) return act('media.prev', {}, 'Pista anterior.');
  let m = /volumen (?:al |a )?(\d{1,3})/.exec(q);
  if (m) return act('audio.volume', { level: Math.min(100, Number(m[1])) }, `Volumen al ${Math.min(100, Number(m[1]))} %.`);
  if (/(sube|subir|mas) (el )?volumen/.test(q)) return act('audio.volume', { level: Math.min(100, (s?.audio.volume ?? 50) + 10) }, 'Subo el volumen.');
  if (/(baja|bajar|menos) (el )?volumen/.test(q)) return act('audio.volume', { level: Math.max(0, (s?.audio.volume ?? 50) - 10) }, 'Bajo el volumen.');
  if (/^(silencio|silencia|mutea|mute)/.test(q)) return act('audio.mute', { on: !s?.audio.muted }, s?.audio.muted ? 'Sonido activado.' : 'Silenciado.');
  if (/que (suena|esta sonando|cancion)/.test(q)) return say(s?.media?.title ? `Suena «${s.media.title}»${s.media.artist ? ` de ${s.media.artist}` : ''}.` : 'No detecto nada reproduciéndose.');

  // ── Energía ──
  if (/(cancela|aborta).*(apagado|reinicio)/.test(q)) return act('power.cancel', {}, 'Cancelo el apagado programado.');
  if (/(apaga|apagar) (el )?(pc|ordenador|equipo|computadora)/.test(q)) return act('power.shutdown', {}, 'Apagaré el PC en 60 s; confirma en pantalla.');
  if (/(reinicia|reiniciar) (el )?(pc|ordenador|equipo|computadora)/.test(q)) return act('power.restart', {}, 'Reiniciaré el PC en 60 s; confirma en pantalla.');
  if (/(suspende|suspender|duerme)/.test(q)) return act('power.sleep', {}, 'Suspenderé el PC; confirma en pantalla.');
  if (/bloquea/.test(q)) return act('power.lock', {}, 'PC bloqueado.');
  if (/apaga (la|las) pantallas?|apaga (el|los) monitor/.test(q)) return act('display.off', {}, 'Monitores apagados.');

  // ── Perfiles y navegación ──
  m = /(modo|perfil) (gaming|juego|trabajo|streaming|stream|trading|bolsa)/.exec(q);
  if (m) {
    const map = { gaming: 'gaming', juego: 'gaming', trabajo: 'work', streaming: 'streaming', stream: 'streaming', trading: 'trading', bolsa: 'trading' };
    return say(`Perfil ${m[2]} activado.`, { profile: map[m[2]] });
  }

  // ── Macros ──
  m = /(?:ejecuta|lanza|activa) (?:la )?macro (.+)/.exec(q);
  if (m) {
    const mac = ctx.macros.list().find((x) => norm(x.name).includes(m[1]) || x.id === m[1]);
    return mac ? act('macro.run', { macroId: mac.id }, `Ejecuto «${mac.name}».`) : say(`No encuentro la macro «${m[1]}».`);
  }

  // ── Launcher ──
  m = /^(?:abre|abrir|lanza|lanzar|inicia|iniciar|ejecuta|juega a|jugar a|pon) (?:el |la |los |las )?(.+)$/.exec(q);
  if (m) {
    const app = ctx.apps.find(m[1]);
    return app ? act('apps.launch', { appId: app.id }, `Abriendo ${app.name}.`) : say(`No encuentro «${m[1]}» entre tus aplicaciones instaladas.`);
  }

  // ── Información del PC ──
  if (!s && /(cpu|gpu|temperatura|ram|memoria|disco|fps|consumo|red)/.test(q)) return say('Aún no tengo datos de telemetría.');
  if (/temperatura|grados|caliente/.test(q)) return say(`CPU ${fmt(s.cpu.temp, ' °C')}, GPU ${fmt(s.gpu?.temp, ' °C')}${s.gpu?.hotspot ? ` (hotspot ${fmt(s.gpu.hotspot, ' °C')})` : ''}.${s.sources.lhm ? '' : ' Instala LibreHardwareMonitor para ver temperaturas.'}`);
  if (/\b(cpu|procesador)\b/.test(q)) return say(`CPU al ${fmt(s.cpu.load, ' %')} a ${fmt(s.cpu.mhz, ' MHz')}, ${fmt(s.cpu.temp, ' °C')}, ${fmt(s.cpu.power, ' W')}.`);
  if (/\b(gpu|grafica)\b/.test(q)) return say(`${s.gpu?.name ?? 'GPU'}: ${fmt(s.gpu?.load, ' %')} de uso, ${fmt(s.gpu?.temp, ' °C')}, VRAM ${fmt((s.gpu?.memUsed ?? 0) / GB, ' GB', 1)}.`);
  if (/\b(ram|memoria)\b/.test(q)) return say(`RAM al ${fmt(s.ram.pct, ' %')} (${fmt(s.ram.used / GB, '', 1)} de ${fmt(s.ram.total / GB, ' GB', 1)}). Mayor consumo: ${s.procs.mem[0]?.name ?? '—'}.`);
  if (/disco|almacenamiento|espacio/.test(q)) return say(s.storage.map((d) => `${d.name} ${fmt(d.free / GB, ' GB')} libres`).join(', ') + '.');
  if (/\bfps\b|fotogramas/.test(q)) return say(s.fps ? `${s.fps.app}: ${s.fps.fps} FPS (1% low ${fmt(s.fps.low1)}).` : 'No hay juego con contador de FPS activo.');
  if (/consumo|vatios|energia/.test(q)) return say(`CPU ${fmt(s.power.cpu, ' W')} + GPU ${fmt(s.power.gpu, ' W')} = ${fmt(s.power.total, ' W')}.`);
  if (/\bred\b|internet|descarga|subida/.test(q)) return say(`Bajada ${fmt(s.net.rx / 1048576, ' MB/s', 2)}, subida ${fmt(s.net.tx / 1048576, ' MB/s', 2)}.`);
  if (/(como esta|estado|salud|diagnostico|analiza)/.test(q)) {
    const h = ctx.diagnostics.health();
    const why = h.reasons.slice(0, 3).map((r) => r.why).join('; ');
    return say(`Salud del PC: ${h.score}/100.${why ? ` Puntos a revisar: ${why}.` : ' Todo en orden.'} Detalles en Diagnóstico.`);
  }
  if (/(que hora|hora es)/.test(q)) return say(`Son las ${new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}.`);
  if (/clima|tiempo hace|llover|temperatura fuera/.test(q)) return say('Te muestro el clima.', { navigate: 'dashboard', widget: 'weather' });
  if (/agenda|calendario|que tengo|reuniones|citas/.test(q)) return say('Abriendo la agenda.', { navigate: 'agenda' });
  if (/bitcoin|btc|ethereum|cripto|bolsa|acciones|mercado|indice/.test(q)) return say('Abriendo mercados.', { navigate: 'markets' });

  return say('No te he entendido. Prueba: «abre Steam», «volumen al 30», «¿cómo está el PC?», «modo gaming», «temperatura», «apaga el PC».');
}
