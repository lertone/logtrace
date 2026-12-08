export function getCurrentWindow() {
  return {
    label: "main",
    onDragDropEvent: async () => () => {},
    onCloseRequested: async () => () => {},
    setAlwaysOnTop: async () => {},
    startDragging: async () => {},
    scaleFactor: async () => 1,
    show: async () => {},
    hide: async () => {},
  };
}
