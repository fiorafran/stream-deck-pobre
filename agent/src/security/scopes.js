// Permisos (scopes) por dispositivo. Principio de mínimo privilegio.
export const SCOPES = {
  'telemetry:read': 'Ver sensores, rendimiento y procesos',
  'diagnostics:read': 'Ver diagnóstico, alertas y recomendaciones',
  'widgets:read': 'Clima, mercados, calendario',
  'calendar:write': 'Crear/editar eventos de la agenda local',
  'ui:write': 'Guardar perfiles, widgets, deck y ajustes de widgets',
  'media:control': 'Multimedia y volumen',
  'apps:launch': 'Abrir aplicaciones y juegos del catálogo',
  'deck:run': 'Ejecutar macros y botones',
  'rgb:control': 'Perfiles de iluminación (OpenRGB)',
  'fans:control': 'Perfiles de ventiladores y planes de energía',
  'power:control': 'Bloquear, suspender, apagar y reiniciar (con confirmación)',
  'process:control': 'Finalizar procesos (con confirmación)',
  'admin': 'Ver auditoría y dispositivos',
};

export const DEFAULT_SCOPES = [
  'telemetry:read', 'diagnostics:read', 'widgets:read', 'calendar:write', 'ui:write',
  'media:control', 'apps:launch', 'deck:run', 'rgb:control', 'fans:control', 'power:control',
];

export const isScope = (s) => Object.hasOwn(SCOPES, s);
