chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setOptions({
    path: "memory_layer_sidepanel.html",
    enabled: true,
  });
});

chrome.action.onClicked.addListener(async tab => {
  if (!tab?.windowId) return;
  await chrome.sidePanel.open({ windowId: tab.windowId });
});
