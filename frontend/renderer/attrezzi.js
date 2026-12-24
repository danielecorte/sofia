// Cosa sta facendo, detto a parole: nel fumetto al posto del nome dello strumento («ha_get_state»).
const LABELS = {
  ha_find_entities: 'chiedo a Home Assistant', ha_get_state: 'chiedo a Home Assistant',
  ha_call_service: 'lo dico a Home Assistant',
  web_search: 'cerco sul web', web_fetch: 'leggo una pagina web',
  get_weather: 'guardo il meteo', set_timer: 'preparo il timer',
  read_calendar: 'guardo il calendario', show_calendar: 'apro il calendario',
  add_calendar_event: 'segno sul calendario', change_calendar_event: 'modifico il calendario',
  delete_calendar_event: 'cancello dal calendario',
  schedule_agenda_reading: "sistemo l'agenda", list_agenda_readings: "guardo l'agenda",
  cancel_agenda_reading: "sistemo l'agenda", set_agenda_reminders: 'sistemo i promemoria',
  play_music: 'cerco la musica', media: 'regolo la musica',
  connect_spotify: 'apro Spotify', unlink_spotify: 'scollego Spotify', spotify_accounts: 'guardo gli account di Spotify',
  dance: 'mi preparo a ballare', karaoke: 'cerco il testo della canzone', change_look: 'mi cambio', wear_costume: 'mi cambio', set_background: 'cambio lo sfondo',
  set_clock_style: "cambio l'orologio", show_page: 'apro la pagina', close_panel: 'chiudo il pannello',
  show_home: 'torno alla schermata iniziale', open: 'apro',
  create_document: 'scrivo il documento', create_presentation: 'preparo la presentazione',
  create_spreadsheet: 'preparo il foglio di calcolo',
  ws_list_files: 'guardo nella cartella', ws_read_file: 'leggo il file', ws_write_file: 'scrivo il file',
  ws_edit_file: 'modifico il file', ws_delete: 'elimino il file', ws_make_folder: 'creo la cartella',
  ws_run_command: 'eseguo un comando', run_command: 'eseguo un comando',
  read_emails: 'guardo la posta', remember_person: 'me lo segno', forget_person: 'lo dimentico',
  network_devices: 'cerco le altre sofIA', network_message: "avviso l'altra sofIA",
  network_documents: "chiedo all'altra sofIA", network_open: "chiedo all'altra sofIA",
  system_info: 'controllo il computer', system_updates: 'controllo gli aggiornamenti',
  install_system_updates: 'avvio gli aggiornamenti', restart_computer: 'preparo il riavvio',
  power_action: 'mi occupo del computer',
};

/** Uno strumento nuovo, senza una frase sua, non mostra mai il nome tecnico. */
export function toolLabel(name) {
  return LABELS[name] || 'un attimo';
}
export const KNOWN = Object.keys(LABELS);
