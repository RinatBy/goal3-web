'use strict';
const MAX_PLAYERS = 12;
const BUTTONS = ['up', 'down', 'left', 'right', 'a', 'b', 'start', 'select'];
const REMOTE_SLOTS = Array.from({length: MAX_PLAYERS - 1}, (_, i) => i + 2);
function emptyButtons() { return Object.fromEntries(BUTTONS.map(key => [key, false])); }
function sanitizeButtons(value) {
  const result = emptyButtons();
  for (const key of BUTTONS) result[key] = value?.[key] === true;
  return result;
}
function emptyInputs() { return Object.fromEntries(REMOTE_SLOTS.map(slot => [slot, emptyButtons()])); }
module.exports = {MAX_PLAYERS, BUTTONS, REMOTE_SLOTS, emptyButtons, emptyInputs, sanitizeButtons};
