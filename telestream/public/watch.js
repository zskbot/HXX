export function library() {
  let state = {};
  try {
    state = JSON.parse(localStorage.getItem("tele-library")) || {};
  } catch {}
  function update(id, patch) {
    state[id] = { ...state[id], ...patch };
    try {
      localStorage.setItem("tele-library", JSON.stringify(state));
    } catch {}
  }
  return {
    update,
    get: (id) => state[id] || {},
    clear: () => {
      for (const id of Object.keys(state)) update(id, { time: 0, seen: 0 });
    },
  };
}
