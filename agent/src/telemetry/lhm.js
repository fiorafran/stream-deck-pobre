// Normaliza sensores de LibreHardwareMonitor / OpenHardwareMonitor a un modelo estable.
const by = (sensors, hwRe, type, nameRes) => {
  const list = sensors.filter((s) => s.t === type && hwRe.test(s.p ?? s.id));
  for (const re of nameRes) {
    const f = list.find((s) => re.test(s.n));
    if (f && f.v !== null) return f.v;
  }
  return null;
};

const CPU = /^\/(amdcpu|intelcpu|cpu)\//i;
const GPU = /^\/(gpu-nvidia|gpu-amd|gpu-intel|nvidiagpu|atigpu|gpu)\//i;
const STORAGE = /^\/(nvme|hdd|ssd|storage)\//i;
// Umbrales que publican algunos discos/chips: no son lecturas y dispararían falsas alarmas.
const THRESHOLD = /warning|critical|limit|threshold|max(imum)? (temp|allowed)/i;

export function parseLhm(lhm) {
  if (!lhm?.s?.length) return null;
  const s = lhm.s;
  const hwName = new Map((lhm.hw ?? []).map((h) => [h.id, h.name]));

  const cpu = {
    temp: by(s, CPU, 'Temperature', [/package/i, /tctl|tdie/i, /core.*(max|average)/i, /^cpu/i, /core/i]),
    power: by(s, CPU, 'Power', [/package/i, /cpu.*(total|power)/i, /core/i]),
    voltage: by(s, CPU, 'Voltage', [/core.*vid|vcore|cpu core/i, /core/i]),
    clock: by(s, CPU, 'Clock', [/core.*average|effective/i, /core #1/i]),
  };

  const gpuIds = [...new Set(s.filter((x) => GPU.test(x.p ?? x.id)).map((x) => x.p))];
  const gpus = gpuIds.map((id) => {
    const mine = s.filter((x) => x.p === id);
    const g = (type, res) => by(mine, /.*/, type, res);
    return {
      id, name: hwName.get(id) ?? 'GPU',
      temp: g('Temperature', [/^gpu core$/i, /core|edge|gpu/i]),
      hotspot: g('Temperature', [/hot ?spot|junction/i]),
      memTemp: g('Temperature', [/memory/i]),
      power: g('Power', [/package|total|board|gpu power/i, /core/i, /.*/]),
      load: g('Load', [/^gpu core$/i, /core|d3d 3d/i]),
      clock: g('Clock', [/core/i]),
      memClock: g('Clock', [/memory/i]),
      fan: g('Fan', [/.*/]),
      fanPct: g('Control', [/fan/i]),
      memUsed: g('SmallData', [/memory used|d3d dedicated memory used/i]),
      memTotal: g('SmallData', [/memory total/i]),
      // FPS que publica el driver de AMD (solo pantalla completa). Respaldo si el lector ETW no tiene permiso.
      driverFps: g('Factor', [/fps/i]),
    };
  });

  const fans = s.filter((x) => x.t === 'Fan' && x.v !== null).map((x) => ({ id: x.id, name: x.n, hw: hwName.get(x.p) ?? '', rpm: x.v }));
  const temps = s.filter((x) => x.t === 'Temperature' && !THRESHOLD.test(x.n) && x.v !== null && x.v > -50 && x.v < 150)
    .map((x) => ({ id: x.id, name: x.n, hw: hwName.get(x.p) ?? '', value: x.v }));
  const voltages = s.filter((x) => x.t === 'Voltage' && x.v !== null)
    .map((x) => ({ id: x.id, name: x.n, hw: hwName.get(x.p) ?? '', value: x.v }));
  const storageTemps = s.filter((x) => x.t === 'Temperature' && STORAGE.test(x.p ?? x.id) && /temperature|composite/i.test(x.n) && !THRESHOLD.test(x.n))
    .map((x) => ({ name: hwName.get(x.p) ?? x.p, value: x.v }));

  // Salud de las unidades (SMART vía LHM). life: % de vida restante que estima la unidad (SSD/NVMe).
  const diskIds = [...new Set(s.filter((x) => STORAGE.test(x.p ?? x.id)).map((x) => x.p))];
  const disks = diskIds.map((id) => {
    const mine = s.filter((x) => x.p === id);
    const g = (type, re) => mine.find((x) => x.t === type && re.test(x.n))?.v ?? null;
    const kind = /^\/nvme\//i.test(id) ? 'nvme' : /^\/ssd\//i.test(id) ? 'ssd' : /^\/hdd\//i.test(id) ? 'hdd' : 'disk';
    return {
      id, name: (hwName.get(id) ?? id).trim(), kind,
      life: g('Level', /^(life|remaining life)$/i),
      wear: g('Level', /percentage used/i),
      spare: g('Level', /^available spare$/i), spareMin: g('Level', /spare threshold/i),
      temp: g('Temperature', /^(temperature|composite temperature)$/i),
      hours: g('Factor', /power on hours/i),
      writtenGB: g('Data', /data written|host writes/i),
    };
  });

  return { cpu, gpus, fans, temps, voltages, storageTemps, disks };
}
