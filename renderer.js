const { ipcRenderer, shell } = require('electron');
const path = require('path');
const fs = require('fs');

// Try to auto-load .env variables if present in the executable folder
try {
  const envPath = path.join(__dirname, '.env');
  if (fs.existsSync(envPath)) {
    const envFile = fs.readFileSync(envPath, 'utf8');
    envFile.split('\n').forEach(line => {
      const parts = line.split('=');
      if (parts.length >= 2) {
        const key = parts[0].trim();
        const value = parts.slice(1).join('=').trim().replace(/(^['"]|['"]$)/g, '');
        process.env[key] = value;
      }
    });
  }
} catch (e) {
  console.log("No local .env file parsed:", e.message);
}

// State variables
let appState = {
  isFolded: true,
  checklist: null, // { title: string, items: [ { id, title, category, details, links: [] } ] }
  checkedIds: {}, // { id: boolean }
  chatHistory: [], // [ { role: 'user'|'assistant', content: string } ]
  rawDocText: ''
};

// UI Elements
const bubbleContainer = document.getElementById('bubble-container');
const cardContainer = document.getElementById('card-container');
const progressIndicator = document.getElementById('progress-indicator');
const progressPercentageBubble = document.getElementById('progress-percentage-bubble');
const appProgressSummary = document.getElementById('app-progress-summary');
const btnSettings = document.getElementById('btn-settings');
const btnCollapse = document.getElementById('btn-collapse');
const btnEmptyStateSetup = document.getElementById('btn-empty-state-setup');

// Tabs
const tabButtons = document.querySelectorAll('.tab-btn');
const tabPanes = document.querySelectorAll('.tab-pane');

// Configuration Form Elements
const cfgEndpoint = document.getElementById('cfg-endpoint');
const cfgKey = document.getElementById('cfg-key');
const cfgDeployment = document.getElementById('cfg-deployment');
const cfgVersion = document.getElementById('cfg-version');
const cfgDocText = document.getElementById('cfg-doc-text');
const btnGenerateChecklist = document.getElementById('btn-generate-checklist');

// Checklist Containers
const checklistPlaceholder = document.getElementById('checklist-placeholder');
const checklistScrollContainer = document.getElementById('checklist-scroll-container');

// Chat Elements
const chatMessagesContainer = document.getElementById('chat-messages-container');
const chatInputText = document.getElementById('chat-input-text');
const btnSendChat = document.getElementById('btn-send-chat');

// Toast dialog
const toast = document.getElementById('toast');

// ----------------------------------------------------
// INITIALIZATION
// ----------------------------------------------------
document.addEventListener('DOMContentLoaded', () => {
  loadConfig();
  loadChecklistState();
  updateWindowSize();
  updateProgressUI();
  renderChecklist();
  
  // Set up event listeners
  setupEventListeners();
});

// ----------------------------------------------------
// STATE & CONFIG LOADING
// ----------------------------------------------------
function loadConfig() {
  // Load config from localStorage, fallback to env variables loaded above
  cfgEndpoint.value = localStorage.getItem('azure_endpoint') || process.env.AZURE_OPENAI_4_1_MODELS_ENDPOINT || '';
  cfgKey.value = localStorage.getItem('azure_key') || process.env.AZURE_OPENAI_4_1_MODELS_KEY || '';
  cfgDeployment.value = localStorage.getItem('azure_deployment') || process.env.AZURE_OPENAI_4_1_MODELS_DEPLOYMENT || 'gpt-5.4-mini';
  cfgVersion.value = localStorage.getItem('azure_version') || process.env.AZURE_OPENAI_4_1_MODELS_VERSION || '2025-01-01-preview';
  
  appState.rawDocText = localStorage.getItem('raw_doc_text') || '';
  cfgDocText.value = appState.rawDocText;
}

function saveConfigToStorage() {
  saveAzureConfigOnly();
  localStorage.setItem('raw_doc_text', cfgDocText.value.trim());
}

function saveAzureConfigOnly() {
  localStorage.setItem('azure_endpoint', cfgEndpoint.value.trim());
  localStorage.setItem('azure_key', cfgKey.value.trim());
  localStorage.setItem('azure_deployment', cfgDeployment.value.trim());
  localStorage.setItem('azure_version', cfgVersion.value.trim());
}

function loadChecklistState() {
  try {
    const listJson = localStorage.getItem('checklist_data');
    if (listJson) {
      appState.checklist = JSON.parse(listJson);
    }
  } catch (e) {
    console.error("Error parsing stored checklist:", e);
  }

  try {
    const checkedJson = localStorage.getItem('checked_ids');
    if (checkedJson) {
      appState.checkedIds = JSON.parse(checkedJson);
    }
  } catch (e) {
    console.error("Error parsing stored checked state:", e);
  }

  try {
    const chatJson = localStorage.getItem('chat_history');
    if (chatJson) {
      appState.chatHistory = JSON.parse(chatJson);
    }
  } catch (e) {
    console.error("Error parsing chat history:", e);
  }
}

function saveChecklistState() {
  if (appState.checklist) {
    localStorage.setItem('checklist_data', JSON.stringify(appState.checklist));
  }
  localStorage.setItem('checked_ids', JSON.stringify(appState.checkedIds));
}

// ----------------------------------------------------
// UI INTERACTION LISTENERS
// ----------------------------------------------------
function setupEventListeners() {
  // Bubble toggle. We deliberately do NOT use -webkit-app-region: drag + a click
  // listener on the same element: on a frameless, always-on-top overlay window,
  // macOS's native drag handling frequently swallows the click before it reaches
  // the page. Instead we track mouse movement manually and decide click vs. drag
  // ourselves, moving the window via IPC when a real drag is detected.
  setupBubbleDragAndClick();

  // Card toggle collapse
  btnCollapse.addEventListener('click', toggleFoldState);

  // Settings Cog Button
  btnSettings.addEventListener('click', () => {
    switchTab('tab-settings');
  });

  // Empty State Button
  btnEmptyStateSetup.addEventListener('click', () => {
    switchTab('tab-settings');
  });

  // Tab change
  tabButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      switchTab(btn.dataset.tab);
    });
  });

  // Autosave Azure config fields immediately on change, independent of checklist
  // generation — otherwise a stale deployment/key/version can get stuck in
  // localStorage until the next full "Generate New Checklist" click.
  [cfgEndpoint, cfgKey, cfgDeployment, cfgVersion].forEach(input => {
    input.addEventListener('change', saveAzureConfigOnly);
  });

  // Generate checklist
  btnGenerateChecklist.addEventListener('click', generateChecklistFromText);

  // Send Chat
  btnSendChat.addEventListener('click', sendChatMessage);
  chatInputText.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      sendChatMessage();
    }
  });

  // Catch clicks to open links in default browser
  document.addEventListener('click', (e) => {
    const link = e.target.closest('a');
    if (link && link.href && (link.href.startsWith('http://') || link.href.startsWith('https://'))) {
      e.preventDefault();
      shell.openExternal(link.href);
    }
  });
}

function toggleFoldState() {
  appState.isFolded = !appState.isFolded;
  updateWindowSize();
}

const DRAG_THRESHOLD_PX = 4;

function setupBubbleDragAndClick() {
  let dragState = null;

  bubbleContainer.addEventListener('mousedown', (e) => {
    dragState = { lastX: e.screenX, lastY: e.screenY, moved: false };
  });

  window.addEventListener('mousemove', (e) => {
    if (!dragState) return;
    const dx = e.screenX - dragState.lastX;
    const dy = e.screenY - dragState.lastY;
    if (dragState.moved || Math.abs(dx) > DRAG_THRESHOLD_PX || Math.abs(dy) > DRAG_THRESHOLD_PX) {
      dragState.moved = true;
      ipcRenderer.send('move-window-by', { dx, dy });
      dragState.lastX = e.screenX;
      dragState.lastY = e.screenY;
    }
  });

  window.addEventListener('mouseup', () => {
    if (!dragState) return;
    if (!dragState.moved) {
      toggleFoldState();
    }
    dragState = null;
  });
}

function updateWindowSize() {
  if (appState.isFolded) {
    document.body.className = 'collapsed';
    ipcRenderer.send('resize-window', { width: 70, height: 70 });
  } else {
    document.body.className = 'expanded';
    ipcRenderer.send('resize-window', { width: 340, height: 500 });
  }
}

function switchTab(tabId) {
  tabButtons.forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tabId);
  });
  tabPanes.forEach(pane => {
    pane.classList.toggle('active', pane.id === tabId);
  });

  // Special focus or UI settings if needed
  if (tabId === 'tab-chat') {
    chatInputText.focus();
    scrollChatToBottom();
  }
}

// Show clean native-like toast
function showToast(message) {
  toast.innerText = message;
  toast.classList.remove('hidden');
  
  // Clone element to reset animation
  const newToastResult = toast.cloneNode(true);
  toast.parentNode.replaceChild(newToastResult, toast);
  
  // Re-fetch object
  const activeToast = document.getElementById('toast');
  setTimeout(() => {
    activeToast.classList.add('hidden');
  }, 2000);
}

// ----------------------------------------------------
// UI RENDERING & LOGIC
// ----------------------------------------------------
function updateProgressUI() {
  if (!appState.checklist || !appState.checklist.items || appState.checklist.items.length === 0) {
    // Empty state
    setProgressPercent(0);
    appProgressSummary.innerText = "0 of 0 tasks completed";
    return;
  }

  const items = appState.checklist.items;
  const total = items.length;
  const completed = items.filter(item => appState.checkedIds[item.id]).length;
  const percent = Math.round((completed / total) * 100);

  setProgressPercent(percent);
  appProgressSummary.innerText = `${completed} of ${total} tasks completed`;
}

function setProgressPercent(percent) {
  // Update progress percentage bubble UI
  progressPercentageBubble.innerText = `${percent}%`;

  // Update ring stroke offset
  const radius = 24;
  const circumference = 2 * Math.PI * radius; // 150.796
  const offset = circumference - (percent / 100) * circumference;
  progressIndicator.style.strokeDashoffset = offset;
}

// Accepts either the new [{label, url}] link format or legacy plain URL strings,
// dedupes by URL while preserving first-seen order, and derives a display domain.
function normalizeItemLinks(rawLinks) {
  if (!Array.isArray(rawLinks)) return [];

  const seenUrls = new Set();
  const result = [];

  rawLinks.forEach(entry => {
    const url = typeof entry === 'string' ? entry : entry && entry.url;
    if (!url || seenUrls.has(url)) return;
    seenUrls.add(url);

    let domain = '';
    try {
      domain = new URL(url).hostname.replace('www.', '');
    } catch (e) {}

    const label = (typeof entry === 'object' && entry.label && entry.label.trim())
      ? entry.label.trim()
      : (domain || 'Link');

    result.push({ label, url, domain: domain && domain !== label ? domain : '' });
  });

  return result;
}

function renderChecklist() {
  if (!appState.checklist || !appState.checklist.items || appState.checklist.items.length === 0) {
    checklistPlaceholder.style.display = 'flex';
    checklistScrollContainer.style.display = 'none';
    return;
  }

  checklistPlaceholder.style.display = 'none';
  checklistScrollContainer.innerHTML = '';
  checklistScrollContainer.style.display = 'block';

  // Group items by category
  const categories = {};
  appState.checklist.items.forEach(item => {
    const cat = item.category || 'General';
    if (!categories[cat]) categories[cat] = [];
    categories[cat].push(item);
  });

  // Render group blocks
  Object.keys(categories).forEach(catName => {
    const groupDiv = document.createElement('div');
    groupDiv.className = 'checklist-category-group';

    const titleDiv = document.createElement('div');
    titleDiv.className = 'checklist-category-title';
    titleDiv.innerText = catName;
    groupDiv.appendChild(titleDiv);

    categories[catName].forEach(item => {
      const taskDiv = document.createElement('div');
      taskDiv.className = 'task-item';
      taskDiv.id = `task-${item.id}`;

      // Mark expands
      const isChecked = !!appState.checkedIds[item.id];

      // Main Row
      const mainRow = document.createElement('div');
      mainRow.className = 'task-main-row';

      // Checkbox container
      const checkboxHitbox = document.createElement('div');
      checkboxHitbox.className = `checkbox-hitbox ${isChecked ? 'checked' : ''}`;
      checkboxHitbox.innerHTML = `
        <div class="custom-checkbox">
          <svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="#ffffff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
        </div>
      `;
      checkboxHitbox.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleTaskChecked(item.id, checkboxHitbox);
      });

      // Title
      const titleSpan = document.createElement('span');
      titleSpan.className = 'task-title';
      titleSpan.innerText = item.title;

      // Expand icon
      const expandIcon = document.createElement('div');
      expandIcon.className = 'task-expand-icon';
      expandIcon.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>`;

      mainRow.appendChild(checkboxHitbox);
      mainRow.appendChild(titleSpan);
      mainRow.appendChild(expandIcon);

      mainRow.addEventListener('click', () => {
        taskDiv.classList.toggle('expanded');
      });

      // Detail section
      const detailsPane = document.createElement('div');
      detailsPane.className = 'task-details-pane';
      detailsPane.innerText = item.details || 'No detailed instructions provided.';

      // Add labeled link list if present, preserving source order
      const normalizedLinks = normalizeItemLinks(item.links);
      if (normalizedLinks.length > 0) {
        const linksDiv = document.createElement('div');
        linksDiv.className = 'task-links';
        normalizedLinks.forEach(({ label, url, domain }) => {
          const linkRow = document.createElement('a');
          linkRow.className = 'link-row';
          linkRow.href = url;
          linkRow.title = url;
          linkRow.innerHTML = `
            <svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
            <span class="link-row-label">${escapeHtml(label)}</span>
            ${domain ? `<span class="link-row-domain">${escapeHtml(domain)}</span>` : ''}
          `;
          linksDiv.appendChild(linkRow);
        });
        detailsPane.appendChild(linksDiv);
      }

      taskDiv.appendChild(mainRow);
      taskDiv.appendChild(detailsPane);
      groupDiv.appendChild(taskDiv);
    });

    checklistScrollContainer.appendChild(groupDiv);
  });
}

function toggleTaskChecked(itemId, elementsWrapper) {
  const isCurrentlyChecked = elementsWrapper.classList.contains('checked');
  if (isCurrentlyChecked) {
    elementsWrapper.classList.remove('checked');
    appState.checkedIds[itemId] = false;
  } else {
    elementsWrapper.classList.add('checked');
    appState.checkedIds[itemId] = true;
  }

  // Update line-through style in interface
  const titleSpan = elementsWrapper.nextElementSibling;
  if (titleSpan) {
    titleSpan.style.textDecoration = !isCurrentlyChecked ? 'line-through' : 'none';
  }

  saveChecklistState();
  updateProgressUI();
}

// ----------------------------------------------------
// LLM REQUEST API CALL
// ----------------------------------------------------
async function makeLLMRequest(systemPrompt, userPrompt) {
  const endpoint = cfgEndpoint.value.trim();
  const key = cfgKey.value.trim();
  const version = cfgVersion.value.trim();
  const model = cfgDeployment.value.trim();

  if (!endpoint || !key) {
    throw new Error("Missing Azure configuration (endpoint or API key).");
  }

  // Clean trailing separator
  const cleanEndpoint = endpoint.endsWith('/') ? endpoint.slice(0, -1) : endpoint;

  // Endpoint path construction
  const url = `${cleanEndpoint}/openai/deployments/${model}/chat/completions?api-version=${version}`;

  const messages = [];
  if (systemPrompt) {
    messages.push({ role: 'system', content: systemPrompt });
  }
  messages.push({ role: 'user', content: userPrompt });

  const payload = {
    messages: messages,
    temperature: 0.1, // low temperature for structured checklist format accuracy
  };

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'api-key': key
    },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    const textErr = await response.text();
    throw new Error(`Azure request failed [${response.status}]: ${textErr}`);
  }

  const data = await response.json();
  if (data.choices && data.choices[0] && data.choices[0].message) {
    return data.choices[0].message.content;
  }
  throw new Error("Invalid response format received from Azure OpenAI API.");
}

// ----------------------------------------------------
// CHECKLIST GENERATION
// ----------------------------------------------------
async function generateChecklistFromText() {
  const textContent = cfgDocText.value.trim();
  if (!textContent) {
    alert("Please paste some document content first.");
    return;
  }

  // Show loading indicator
  const btnText = btnGenerateChecklist.querySelector('span');
  const spinner = btnGenerateChecklist.querySelector('.spinner');
  
  btnText.innerText = "Analyzing doc...";
  spinner.classList.remove('hidden');
  btnGenerateChecklist.disabled = true;

  // Save current configurations
  saveConfigToStorage();

  const systemPrompt = `You are a detailed onboarding assistant. Analyze the raw onboarding document text provided and create a clean, step-by-step onboarding checklist.
Group related tasks into sensible categories (e.g. "Dev Setup", "Admin Tasks", "Team Onboarding").
Inside details, summarize what needs to be done.

Look for any reference links or URLs in the text (like GitHub, Jira, tools URLs, dashboards, docs) and associate them with their respective steps. For each link, extract a short, meaningful "label" describing what it is:
- If the source text has markdown link syntax like [Some Text](url), use "Some Text" (cleaned up) as the label.
- Otherwise write a concise label yourself from surrounding context (e.g. "1Password", "Team Calendar", "Product Deep Dive recording") — never just repeat the domain name.
- Do not include the same URL more than once within a single item's links array.
- Preserve the order the links appear in the source text.

Format your output strictly as a JSON object, with NO markdown code wrappers like \`\`\`json.

XML/JSON Schema to match:
{
  "title": "Onboarding Checklist",
  "items": [
    {
      "id": "item_1",
      "title": "Config Git SSH Credentials",
      "category": "Dev Setup",
      "details": "Create a new ssh public key and upload to GitHub developer console profile settings.",
      "links": [
        { "label": "GitHub SSH Keys Settings", "url": "https://github.com/settings/keys" }
      ]
    }
  ]
}`;

  try {
    const rawResponse = await makeLLMRequest(systemPrompt, textContent);
    
    // Clean response (strip potential markdown wrapper logs)
    let cleanedResponse = rawResponse.trim();
    if (cleanedResponse.startsWith('```')) {
      // remote initial ```json or similar line
      cleanedResponse = cleanedResponse.replace(/^```[a-zA-Z]*\n/, '');
      // remove closing ```
      cleanedResponse = cleanedResponse.replace(/\n```$/, '');
    }

    const checklistData = JSON.parse(cleanedResponse);

    // Save and reset state
    appState.checklist = checklistData;
    appState.checkedIds = {};
    appState.chatHistory = [
      { role: 'assistant', content: `I have parsed the onboarding document successfully and generated a checklist with ${checklistData.items.length} tasks! How can I help you work on these steps?` }
    ];
    appState.rawDocText = textContent;

    saveChecklistState();
    localStorage.setItem('chat_history', JSON.stringify(appState.chatHistory));

    // Reset UI
    renderChecklist();
    updateProgressUI();
    renderChatHistory();

    // Show toast and navigate
    showToast("Checklist generated!");
    switchTab('tab-checklist');

  } catch (err) {
    console.error(err);
    alert(`Failed to generate checklist: ${err.message}`);
  } finally {
    btnText.innerText = "Generate New Checklist";
    spinner.classList.add('hidden');
    btnGenerateChecklist.disabled = false;
  }
}

// ----------------------------------------------------
// CHAT INTERFACE
// ----------------------------------------------------
renderChatHistory(); // Render initial greeting on load

function renderChatHistory() {
  chatMessagesContainer.innerHTML = '';
  appState.chatHistory.forEach(msg => {
    appendMsgToHTML(msg.role, msg.content);
  });
  scrollChatToBottom();
}

function appendMsgToHTML(role, content) {
  const msgDiv = document.createElement('div');
  msgDiv.className = `message ${role}`;

  const contentDiv = document.createElement('div');
  contentDiv.className = 'message-content';
  contentDiv.innerHTML = renderChatMarkdown(content);

  msgDiv.appendChild(contentDiv);
  chatMessagesContainer.appendChild(msgDiv);
}

function escapeHtml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// Minimal markdown renderer for chat bubbles: bold, inline code, links, and
// bullet/numbered lists. Escapes HTML first so LLM output can't inject markup.
function renderChatMarkdown(raw) {
  const escaped = escapeHtml(raw);
  const lines = escaped.split('\n');

  const htmlParts = [];
  let listBuffer = [];
  let listType = null; // 'ul' | 'ol'

  const flushList = () => {
    if (listBuffer.length === 0) return;
    htmlParts.push(`<${listType}>${listBuffer.join('')}</${listType}>`);
    listBuffer = [];
    listType = null;
  };

  const inline = (text) => {
    return text
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>');
  };

  lines.forEach(line => {
    const bulletMatch = line.match(/^\s*[-*]\s+(.*)$/);
    const numberedMatch = line.match(/^\s*\d+[.)]\s+(.*)$/);

    if (bulletMatch) {
      if (listType !== 'ul') { flushList(); listType = 'ul'; }
      listBuffer.push(`<li>${inline(bulletMatch[1])}</li>`);
      return;
    }
    if (numberedMatch) {
      if (listType !== 'ol') { flushList(); listType = 'ol'; }
      listBuffer.push(`<li>${inline(numberedMatch[1])}</li>`);
      return;
    }

    flushList();
    if (line.trim() === '') {
      htmlParts.push('<div class="msg-spacer"></div>');
    } else {
      htmlParts.push(`<p>${inline(line)}</p>`);
    }
  });
  flushList();

  return htmlParts.join('');
}

function showTypingIndicator() {
  const loader = document.createElement('div');
  loader.className = 'message assistant typing-animation';
  loader.id = 'chat-typing-indicator';
  loader.innerHTML = `
    <div class="message-content typing-indicator">
      <span></span><span></span><span></span>
    </div>
  `;
  chatMessagesContainer.appendChild(loader);
  scrollChatToBottom();
}

function hideTypingIndicator() {
  const loader = document.getElementById('chat-typing-indicator');
  if (loader) {
    loader.remove();
  }
}

function scrollChatToBottom() {
  chatMessagesContainer.scrollTop = chatMessagesContainer.scrollHeight;
}

async function sendChatMessage() {
  const rawQuestion = chatInputText.value.trim();
  if (!rawQuestion) return;

  // Append user message
  chatInputText.value = '';
  appState.chatHistory.push({ role: 'user', content: rawQuestion });
  appendMsgToHTML('user', rawQuestion);
  scrollChatToBottom();

  if (!appState.rawDocText) {
    appendMsgToHTML('assistant', "I don't have document context yet! Please paste your onboarding text in the settings panel to enable Q&A helper support.");
    scrollChatToBottom();
    return;
  }

  showTypingIndicator();

  // Create prompt combining context doc + history
  const systemPrompt = `You are HoverBot, a helpful assistant helping the user navigate their onboarding checklist.
Refer to the Onboarding Document context below to answer their questions. Keep your answers brief, concrete, and highly actionable.

Onboarding Document Context:
---
${appState.rawDocText}
---

Recent Checklist Progress:
${JSON.stringify(appState.checklist ? appState.checklist.items.map(it => ({ task: it.title, done: !!appState.checkedIds[it.id] })) : [])}`;

  try {
    const responseText = await makeLLMRequest(systemPrompt, rawQuestion);

    hideTypingIndicator();
    appState.chatHistory.push({ role: 'assistant', content: responseText });
    appendMsgToHTML('assistant', responseText);
    
    // Save chat history
    localStorage.setItem('chat_history', JSON.stringify(appState.chatHistory));
    scrollChatToBottom();
  } catch (err) {
    hideTypingIndicator();
    console.error(err);
    appendMsgToHTML('assistant', `Error processing request: ${err.message}`);
    scrollChatToBottom();
  }
}
