/**
 * Browser half of dsh-mochi-mail: the global footer and Mochi Mail settings.
 *
 * Reads and writes the plugin's own config through the Host route
 * /api/mochi-mail, shows mailbox sign-in status and one-time token state, and
 * produces a self-contained handoff prompt for the user's personal agent.
 */
window.__ModuleLoader__.load({
  id: 'dsh-mochi-mail',
  factory(require) {
    const React = require('react');
    const { createPortal } = require('react-dom');
    const h = React.createElement;
    const { useState, useEffect, useCallback, useRef } = React;

    const NS = 'mochi-mail';
    const API = '/api/mochi-mail';

    const EN = {
      nav: 'Mochi Mail',
      title: 'Mochi Mail',
      intro: 'Ask Muse or another personal agent to send a signed task. Mochi works on this computer and emails back a signed result.',
      working: '{n} working', waiting: '{n} queued', idle: 'Idle', stale: 'Status unavailable', checking: 'Checking status',
      workingOne: 'Working', queuedOne: 'Queued',
      groupLabel: 'Workspaces for new tasks',
      groupDate: 'One workspace per day', groupTopic: 'Matching project, or a new workspace', groupTask: 'A workspace for each task',
      groupDateHint: 'Each new task opens its own session, named after the task, inside that day’s workspace. Tasks of the same day can run side by side. Replies continue the original session.',
      groupTopicHint: 'A clear match opens a new session with access to the project files. Uncertain matches get a separate workspace. Replies continue the original session.',
      groupTaskHint: 'Every new task gets a separate workspace and session. Replies continue the original session.',
      zoneLabel: 'Time zone', zoneHint: 'Decides which day a task belongs to. Blank uses this computer’s clock.',
      keywordsLabel: 'Keywords that keep projects apart',
      keywordsHint: 'Company or client names whose work must not mix. A task that mentions one joins only a project that mentions it too. Separate them with commas.',
      projects: 'Additional DSH workspaces', noProjects: 'No additional workspaces available.',
      projectHint: 'By default, only Mochi projects from the same sender are considered. Select other projects only if Mochi may read and write their files. Save settings to apply.',
      missingProject: 'Unavailable project', fresh: 'New workspace', reused: 'New session', resumed: 'Same session',
      howTitle: 'How it works',
      how1: 'Connect the mailbox Mochi watches and choose who may send it tasks.',
      how2: 'Issue a list of one-time keys and copy the handoff prompt to your personal agent.',
      how3: 'Ask your agent for a task. Name a model if you want one. A new email starts a new session, and a reply continues it.',
      loading: 'Loading…',
      retry: 'Retry',
      refresh: 'Refresh',
      sectionMailbox: 'Mailbox and connection',
      mailboxLabel: 'Monitored mailbox',
      mailboxHint: 'Outlook only for now: an Outlook.com or Microsoft 365 address that Mochi checks for signed tasks. You can send tasks from any address, including Gmail. Use a dedicated mailbox for best separation. Changing it signs out the previous mailbox.',
      notConfigured: 'No monitored mailbox is set yet. Enter an Outlook address below and save.',
      signedInAs: 'Connected as {account}',
      signedInMismatch: 'Signed in as {account}, but the settings name {mailbox}. Save a different mailbox or sign out, then connect again.',
      notSignedIn: 'Not connected yet.',
      signInWaiting: 'Complete the Microsoft sign-in',
      signInCode: 'Enter this code at {link}',
      signInCodeHelp: 'Open the sign-in link, enter the code shown above, and sign in to {mailbox}. Microsoft may mark the app as unverified. This page checks automatically.',
      signInExpired: 'The code expired; a new one will appear automatically.',
      connect: 'Connect mailbox',
      checkSignIn: 'Check sign-in now',
      signOut: 'Sign out',
      pollNow: 'Check inbox now',
      lastChecked: 'Last inbox check: {time}',
      neverChecked: 'Not checked yet.',
      needsMailbox: 'Save a monitored mailbox first.',
      sectionSettings: 'Mailbox settings',
      allowLabel: 'Allowed senders (one email address per line)',
      allowHint: 'Only messages from these addresses can be tasks. Add your own addresses; the personal agent sends from one of them.',
      subjectLabel: 'Subject tag',
      subjectHint: 'Task emails must contain this tag in the subject, shown as [{tag}].',
      rootLabel: 'Task folder',
      rootHint: 'Where new task workspaces are created. Leave blank for ~/Desktop/Mochi Tasks.',
      modeLabel: 'Default mode',
      modePlugin: 'Plugin default (mochi)',
      modeHint: 'The agent preset used when a signed email does not name one.',
      modelLabel: 'Default model',
      effortLabel: 'Reasoning effort',
      modelHint: 'Pick from the models available in this DSH. “DSH default” follows whatever default model you have selected for DSH.',
      modelDshDefault: 'DSH default',
      modelLoading: 'Loading available models…',
      modelFailed: 'Could not load models: {message}',
      modelRetry: 'Retry',
      effortDefault: 'Model default',
      sigLabel: "Mochi's signature",
      sigHint: 'Appended to every email Mochi sends (Started, Done/Failed, Not started). Plain text. Leave blank to send no signature.',
      pollLabel: 'Check the mailbox every (minutes)',
      autoSignIn: 'Start Microsoft sign-in automatically when disconnected',
      replyAccept: 'Send a short "Started" acknowledgement by email',
      replyComplete: 'Email the signed result when a task finishes',
      maxTasksLabel: 'Max signed instructions per hour (0 = no cap)',
      maxAttachLabel: 'Max attachments per email',
      save: 'Save settings',
      saving: 'Saving…',
      saved: 'Settings saved.',
      sectionAdvanced: 'Advanced: use your own Microsoft app',
      keysGone: 'The private keys for this list are not stored on this computer. If your agent already has them, nothing is needed. Otherwise generate a new list.',
      keyFile: 'A private key file is on this computer at {path}. Any task Mochi runs could read it. Give it to your agent, then delete it here.',
      clientIdLabel: 'Microsoft application (client) ID',
      clientIdBuiltIn: 'Built-in Mochi app',
      tenantLabel: 'Tenant',
      clientIdHint: 'Most people leave both blank, and Mochi uses its built-in app. If you registered your own app, paste its client ID here; the README has the steps. Fill in Tenant only if your app is limited to one organization or to personal accounts.',
      signInAppChanged: 'This mailbox was connected through a different Microsoft app from the one Mochi now uses. It keeps working. To switch, press Connect mailbox and approve the new sign-in.',
      signInKept: 'The new sign-in did not finish: {reason} Your mailbox is still connected with the old one.',
      signInReplacing: 'Your mailbox stays connected with the old sign-in until you approve this one.',
      sectionTokens: 'One-time task keys',
      tokensNone: 'No one-time key list has been issued yet.',
      tokensHint: 'Before a trip, generate a fresh list. Then download the JSON file and upload it to your personal agent (Muse).',
      tokensSummary: 'List {short} · {remaining} of {total} keys unused · valid until {expires}',
      tokensExpired: 'This key list has expired. Generate a fresh list.',
      tokensRevoked: 'This key list was revoked. Generate a fresh list.',
      daysLabel: 'Valid for (days)',
      countLabel: 'Number of one-time keys',
      issue: 'Generate new keys',
      issueConfirm: 'This immediately invalidates the current key list and the JSON you gave your agent. Click again to generate new keys.',
      shareModels: 'Include my model list in the keys file',
      shareModelsHint: 'Lists each model with the names you see in DSH and the ID DSH needs, so your agent can find “baidu deepseek” by itself. It has no API keys or web addresses. Save settings to apply.',
      agentEffort: 'Let my agent choose the thinking level',
      agentEffortHint: 'Your agent picks a level that suits each task, from the ones the model offers. A level you ask for comes first. When this is off, or your agent is unsure, tasks use the model’s usual level or the reasoning effort set above. Copy the model list again after you change this.',
      copyModels: 'Copy model list', modelsCopied: '{n} models copied. Paste them to your agent.',
      modelsManual: 'Could not copy automatically. Select the text below and press Ctrl+C.',
      copyModelsHint: 'Added or renamed a model since you sent the keys? Copy the list and paste it to your agent. New keys are not needed.',
      downloadKeys: 'Download keys JSON',
      downloadHint: 'Upload this JSON file to Muse (or your personal agent). If Muse already knows how Mochi mail works, this file is all it needs — no new instructions are required. The file contains private one-time keys: never email it or post it anywhere.',
      downloaded: 'Keys JSON downloaded. Upload it to Muse.',
      downloadFailed: 'Could not download keys: {message}',
      revoke: 'Revoke all unused keys',
      revokeConfirm: 'Revoke every unused key in the current list? This cannot be undone. Click again to confirm.',
      issued: 'New keys generated, valid until {expires}. Download the JSON file now and upload it to your agent: the private keys are never saved on this computer and are gone after DSH restarts.',
      revoked: 'Unused keys revoked.',
      sectionHandoff: 'Handoff to your personal agent',
      handoffIntro: 'For a brand-new personal agent, or the first time: copy the prompt below into a private chat. It bundles the protocol, one-time private keys and the signing helper. If your agent already knows how Mochi mail works, you only need Download keys JSON above.',
      handoffWarn: 'The prompt contains private one-time keys. Treat it like a password: only paste it into your own trusted agent, never email it or post it anywhere.',
      handoffNone: 'Generate a key list above first; the optional full handoff prompt then appears here.',
      copyHandoff: 'Copy handoff prompt',
      copied: 'Copied to clipboard',
      copyFailed: 'Could not copy automatically. The text is selected in the box above — press Ctrl+C.',
      handoffPath: 'The protocol and signing helper, without any keys, are also saved at {dir}.',
      sectionTasks: 'Recent tasks',
      tasksNone: 'No tasks yet.',
      taskStatus: 'Status',
      taskTokens: 'Key',
      sectionError: 'Something went wrong: {message}',
      retryApi: 'Retry',
    };

    const ZH = {
      nav: 'Mochi 邮件',
      title: 'Mochi 邮件',
      intro: '让 Muse 或其他个人助手发送签名任务。Mochi 会在这台电脑上完成任务，并通过邮件发回签名结果。',
      working: '正在处理 {n} 项', waiting: '{n} 项排队中', idle: '空闲', stale: '状态不可用', checking: '查询状态中',
      workingOne: '工作中', queuedOne: '排队中',
      groupLabel: '新任务的工作区',
      groupDate: '每天一个工作区', groupTopic: '匹配的项目，否则新建工作区', groupTask: '每个任务一个工作区',
      groupDateHint: '每个新任务都会在当天的工作区中新建会话，并以任务命名。同一天的任务可以同时进行。回复沿用原会话。',
      groupTopicHint: '明确匹配时会在原项目中新建会话，共享项目文件。无法确定时另建工作区。回复沿用原会话。',
      groupTaskHint: '每个新任务都有单独的工作区和会话。回复沿用原会话。',
      zoneLabel: '时区', zoneHint: '用来判断任务属于哪一天。留空则使用这台电脑的时钟。',
      keywordsLabel: '用于区分项目的关键词',
      keywordsHint: '填写工作内容不能混在一起的公司或客户名称。提到某个名称的任务，只会加入同样提到该名称的项目。用逗号分隔。',
      projects: '其他 DSH 工作区', noProjects: '没有其他可用工作区。',
      projectHint: '默认只匹配同一发件人的 Mochi 项目。仅勾选允许 Mochi 读写的其他项目，保存设置后生效。',
      missingProject: '工作区不可用', fresh: '新工作区', reused: '新会话', resumed: '原会话',
      howTitle: '使用流程',
      how1: '连接 Mochi 收取邮件的邮箱，并设置哪些发件人可以向它发送任务。',
      how2: '签发一组一次性密钥，把交接提示词复制给你的个人 agent。',
      how3: '向你的 agent 提出任务，需要时可以指定模型。新邮件会新建会话，回复则继续原会话。',
      loading: '加载中…',
      refresh: '刷新',
      sectionMailbox: '邮箱与连接',
      mailboxLabel: '受监控的邮箱',
      mailboxHint: '目前仅支持 Outlook：Mochi 会检查这个 Outlook.com 或 Microsoft 365 邮箱中的签名任务。你可以从任何邮箱（包括 Gmail）发送任务。建议使用专用邮箱。更改邮箱会移除原邮箱的登录。',
      notConfigured: '还没有设置受监控的邮箱。请在下方填写 Outlook 邮箱地址并保存。',
      signedInAs: '已连接：{account}',
      notSignedIn: '尚未连接。',
      connect: '连接邮箱',
      checkSignIn: '立即检查登录',
      signOut: '退出登录',
      pollNow: '立即检查收件箱',
      sectionSettings: '邮箱设置',
      allowLabel: '允许的发件人（每行一个邮箱地址）',
      allowHint: '只有来自这些地址的邮件才能作为任务。',
      subjectLabel: '主题标签',
      rootLabel: '任务文件夹',
      modeLabel: '默认模式',
      modelLabel: '默认模型',
      effortLabel: '推理程度',
      modelHint: '从当前 DSH 可用的模型中选择。「DSH 默认」跟随你在 DSH 中选择的默认模型。',
      modelDshDefault: 'DSH 默认',
      modelLoading: '正在加载可用模型…',
      modelFailed: '无法加载模型：{message}',
      modelRetry: '重试',
      effortDefault: '模型默认',
      sigLabel: 'Mochi 的签名',
      sigHint: '附加到 Mochi 发出的每封邮件末尾（Started、Done/Failed、Not started）。纯文本，留空则不添加签名。',
      pollLabel: '检查邮箱间隔（分钟）',
      replyAccept: '任务开始后发送「Started」确认邮件',
      replyComplete: '任务完成后用邮件发回签名结果',
      save: '保存设置',
      saved: '设置已保存。',
      sectionAdvanced: '高级：使用你自己的 Microsoft 应用',
      clientIdLabel: 'Microsoft 应用程序（客户端）ID',
      clientIdBuiltIn: '内置的 Mochi 应用',
      tenantLabel: '租户（Tenant）',
      clientIdHint: '一般两项都留空即可，Mochi 会使用内置的应用。如果你注册了自己的应用，请在这里填写它的客户端 ID；步骤见 README。只有当你的应用仅限某个组织或仅限个人帐户时，才需要填写租户。',
      signInAppChanged: '这个邮箱是通过另一个 Microsoft 应用连接的，与 Mochi 现在使用的不同。它仍然有效。如需切换，请点击「连接邮箱」并批准新的登录。',
      signInKept: '新的登录没有完成：{reason} 邮箱仍通过原来的登录保持连接。',
      signInReplacing: '在你批准新的登录之前，邮箱会继续使用原来的登录。',
      sectionTokens: '一次性任务密钥',
      tokensNone: '尚未签发一次性密钥列表。',
      tokensHint: '出行前生成一组新密钥，然后下载 JSON 文件并上传给你的个人 agent（Muse）。',
      daysLabel: '有效期（天）',
      countLabel: '一次性密钥数量',
      issue: '生成新密钥',
      issueConfirm: '这会立即作废旧列表以及你交给 agent 的 JSON 文件。再点一次确认生成新密钥。',
      shareModels: '在密钥文件中附上我的模型列表',
      shareModelsHint: '列出每个模型在 DSH 中的显示名称和 DSH 需要的 ID，你的 agent 就能自己找到“百度 deepseek”。其中没有 API 密钥或网址。保存设置后生效。',
      agentEffort: '让我的 agent 选择推理程度',
      agentEffortHint: 'agent 会从模型提供的级别中，为每个任务选择合适的一个。你指定的级别优先。关闭此项或 agent 无法判断时，使用模型平时的级别，或上方设置的推理程度。更改后请重新复制模型列表。',
      copyModels: '复制模型列表', modelsCopied: '已复制 {n} 个模型，请粘贴给你的 agent。',
      copyModelsHint: '发送密钥后又添加或重命名了模型？复制列表并粘贴给你的 agent，不需要重新生成密钥。',
      downloadKeys: '下载密钥 JSON',
      downloadHint: '把这个 JSON 文件上传给 Muse（或你的个人 agent）。如果 Muse 已经知道 Mochi 邮件的协议，只需要这个文件，不需要重新发送说明。文件中包含一次性私钥，切勿通过邮件发送或公开发布。',
      downloaded: '密钥 JSON 已下载，请上传给 Muse。',
      downloadFailed: '下载密钥失败：{message}',
      revoke: '撤销所有未使用密钥',
      issued: '新密钥已生成，有效期至 {expires}。请现在下载 JSON 文件并上传给你的 agent：私钥不会保存在这台电脑上，DSH 重启后即消失。',
      keysGone: '此列表的私钥没有保存在这台电脑上。如果你的 agent 已经有了，无需操作；否则请生成新列表。',
      keyFile: '这台电脑上有一个私钥文件：{path}。Mochi 运行的任何任务都可能读取它。请交给你的 agent，然后在此删除。',
      revoked: '未使用的密钥已撤销。',
      sectionHandoff: '交接给你的个人 agent',
      handoffIntro: '第一次使用，或需要接入一个全新的个人 agent 时：把下面的提示词复制到私人对话里；它包含协议、一次性私钥和签名工具。如果 agent 已经知道 Mochi 邮件怎么用，只需要点击上面的「下载密钥 JSON」。',
      handoffWarn: '提示词中包含一次性私钥，请像密码一样保管：只粘贴给你信任的个人 agent，切勿通过邮件发送或公开发布。',
      handoffNone: '请先生成密钥列表，之后这里会出现可选的完整交接提示词。',
      copyHandoff: '复制交接提示词',
      copied: '已复制到剪贴板',
      sectionTasks: '最近的任务',
      tasksNone: '还没有任务。',
      retry: '重试',
      signedInMismatch: '当前登录的是 {account}，但设置中的邮箱是 {mailbox}。请保存另一个邮箱，或退出后重新连接。',
      signInWaiting: '请完成 Microsoft 登录',
      signInCode: '在 {link} 输入此代码',
      signInCodeHelp: '打开登录链接，输入上方代码，然后登录 {mailbox}。Microsoft 可能会提示该应用未经验证。本页会自动检查结果。',
      signInExpired: '代码已过期，稍后会自动显示新代码。',
      lastChecked: '上次检查收件箱：{time}',
      neverChecked: '尚未检查。',
      needsMailbox: '请先保存要监控的邮箱。',
      subjectHint: '任务邮件的主题必须包含此标签，显示为 [{tag}]。',
      rootHint: '新任务工作区的创建位置。留空则使用 ~/Desktop/Mochi Tasks。',
      modePlugin: '插件默认（mochi）',
      modeHint: '签名邮件没有指定模式时使用的 Agent 预设。',
      autoSignIn: '断开连接时自动开始 Microsoft 登录',
      maxTasksLabel: '每小时最多处理的签名指令数（0 = 不限）',
      maxAttachLabel: '每封邮件最多附件数',
      saving: '正在保存…',
      tokensSummary: '列表 {short} · 剩余 {remaining} / {total} 个密钥 · 有效期至 {expires}',
      tokensExpired: '此密钥列表已过期，请重新生成。',
      tokensRevoked: '此密钥列表已撤销，请重新生成。',
      revokeConfirm: '要撤销当前列表中所有未使用的密钥吗？此操作无法撤回。再次点击确认。',
      copyFailed: '无法自动复制。上方文本框中的内容已选中，请按 Ctrl+C。',
      handoffPath: '协议和签名工具（不含密钥）也保存在 {dir}。',
      taskStatus: '状态',
      taskTokens: '密钥',
      sectionError: '出现问题：{message}',
      retryApi: '重试',
      modelsManual: '无法自动复制。请选中下方文本并按 Ctrl+C。',
    };

    const textStyle = {
      width: '100%', boxSizing: 'border-box', padding: '7px 9px', fontSize: 13, fontFamily: 'inherit',
      color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-alias-bg-base)',
      border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 6, outline: 'none',
    };
    const labelStyle = { display: 'block', fontSize: 12, color: 'var(--dsw-alias-label-secondary)', marginBottom: 4 };
    const hintStyle = { fontSize: 11, color: 'var(--dsw-alias-label-secondary)', marginTop: 4, lineHeight: 1.45 };
    const cardStyle = {
      border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 10, padding: '16px 18px', marginBottom: 16,
      background: 'var(--dsw-alias-bg-layer-2)',
    };
    const btn = (primary) => ({
      padding: '7px 12px', fontSize: 13, fontWeight: 500, borderRadius: 6,
      cursor: 'pointer', border: primary ? '1px solid var(--dsw-alias-brand-primary)' : '1px solid var(--dsw-alias-border-l2)',
      color: primary ? '#fff' : 'var(--dsw-alias-label-primary)',
      background: primary ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-bg-base)',
    });

    async function api(action, payload, signal) {
      const response = await fetch(API, {
        method: 'POST', credentials: 'same-origin', signal,
        headers: { 'content-type': 'application/json', 'x-mochi-mail': '1' },
        body: JSON.stringify({ action, ...(payload || {}) }),
      });
      const data = await response.json().catch(() => null);
      if (!data) throw new Error(`HTTP ${response.status}`);
      if (!data.ok) throw new Error(data.message || 'Request failed');
      return data.value;
    }

    // Fixed, local artwork only. No message, account or task values enter this SVG.
    const mascotArt = `
      <ellipse cx="48" cy="86" rx="34" ry="5" fill="#334263" opacity=".13"/>
      <g class="mm-hop" stroke="#42374A" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
        <g class="mm-sprout" stroke="#35544A" stroke-width="2.7">
          <path fill="#A1D883" d="M48 26C46 15 37 11 28 13C29 22 38 27 48 26Z"/>
          <path fill="#72CA95" d="M48 26C48 14 56 7 69 9C68 19 61 25 48 26Z"/>
          <path fill="none" d="M48 30L48 25L57 17"/>
        </g>
        <path fill="#FFF9F5" d="M8 64C8 46 21 25 48 25S88 46 88 64C88 81 74 86 48 86S8 81 8 64Z"/>
        <path fill="#F0E3EB" stroke="none" d="M10 60C13 75 23 77 48 78S84 74 86 60C89 77 79 84 48 84S7 77 10 60Z"/>
        <path d="M24 40Q29 34 37 33" stroke="white" stroke-width="5" fill="none"/>
        <g stroke="none">
          <ellipse fill="#FFB3B5" cx="25" cy="60" rx="7.2" ry="4.2"/>
          <ellipse fill="#FFB3B5" cx="71" cy="60" rx="7.2" ry="4.2"/>
          <ellipse fill="#392F42" cx="32.5" cy="51" rx="4.6" ry="6.1"/>
          <ellipse fill="#392F42" cx="63.5" cy="51" rx="4.6" ry="6.1"/>
          <circle fill="white" cx="31.2" cy="49" r="1.75"/>
          <circle fill="white" cx="62.2" cy="49" r="1.75"/>
        </g>
        <path d="M42.5 56Q45 61 48 56Q51 61 53.5 56" stroke-width="2.6" fill="none"/>
        <g class="mm-letter">
          <rect x="28" y="65" width="40" height="23" rx="4.5" fill="#90CCFF" stroke="#2F4973" stroke-width="2.8"/>
          <path fill="#D8EEFF" stroke="#2F4973" stroke-width="2.5" d="M29 67L46 78Q48 79 50 78L67 67Q66 65 63 65H33Q30 65 29 67Z"/>
          <path fill="#F88090" stroke="none" d="M48 75C43 70 39 77 48 82C57 77 53 70 48 75Z"/>
          <path class="mm-left" d="M22 68C28 63 36 65 36 71C36 77 28 78 23 74" fill="#FFF9F5" stroke-width="2.7"/>
          <path class="mm-right" d="M74 68C68 63 60 65 60 71C60 77 68 78 73 74" fill="#FFF9F5" stroke-width="2.7"/>
        </g>
      </g>`;
    const motionCSS = `
      .mm-busy .mm-hop{transform-origin:48px 86px;animation:mm-bob 1.38s ease-in-out infinite}
      .mm-busy .mm-sprout{transform-origin:48px 26px;animation:mm-nod 1.38s ease-in-out infinite}
      .mm-busy .mm-letter{transform-origin:48px 76px;animation:mm-sort .69s ease-in-out infinite}
      .mm-busy .mm-left,.mm-busy .mm-right{animation:mm-pat .69s ease-in-out infinite}
      .mm-busy .mm-right{animation-delay:-.345s}
      .mm-busy .mm-star{transform-origin:81px 26px;animation:mm-shine 1.38s ease-in-out infinite}
      @keyframes mm-bob{0%,100%{transform:scale(1.025,.97)}45%{transform:translateY(-4px) scale(.985,1.01)}}
      @keyframes mm-nod{0%,100%{transform:rotate(-7deg)}50%{transform:rotate(10deg)}}
      @keyframes mm-sort{0%,100%{transform:rotate(-3deg)}50%{transform:rotate(3deg) translateY(-1px)}}
      @keyframes mm-pat{0%,60%,100%{transform:none}30%{transform:translateY(-4px)}}
      @keyframes mm-shine{0%,100%{transform:scale(.45);opacity:.4}50%{transform:scale(1);opacity:1}}
      /* DSH renders a list outlet as display:contents. Its stock Plugins item
         already takes a whole row. Stack entries only while this slot is ours. */
      [data-slot="sidebar.footer.action"]:has(> .mm-footer-host){
        display:flex!important;flex-direction:column;align-items:stretch;min-width:0;width:100%
      }
      .mm-footer-host{display:contents}
      .mm-footer-status{box-sizing:border-box;display:flex;align-items:center;flex:none;
        color:var(--dsw-alias-label-primary,inherit);line-height:1.3;min-width:0;gap:8px;
        font:inherit;font-size:14px;white-space:nowrap}
      .mm-footer-status[data-placement="row"]{padding:0 8px 0 0;width:100%;height:44px;margin-top:4px}
      .mm-footer-status[data-placement="rail"]{height:38px;width:36px;justify-content:center;margin-top:5px}
      .mm-footer-status[data-placement="account"]{margin-inline-start:auto;align-self:center;flex-shrink:0;justify-content:center;width:34px}
      :is(button,a,[role="button"]) .mm-footer-status[data-placement="account"]{pointer-events:none}
      .mm-footer-reading{margin-inline-start:auto;color:var(--dsw-alias-label-secondary,#687185);
        font-size:12px;line-height:16px;min-width:0;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums}
      .mm-footer-status[data-mochi="busy"] .mm-footer-reading{color:var(--dsw-alias-brand-primary,#3868db);font-weight:500}
      .mm-face{position:relative;display:inline-grid;place-items:center;flex:none;isolation:isolate;
        width:34px;height:34px;border-radius:50%;--mm-accent:var(--dsw-alias-brand-primary,#416ee4)}
      .mm-face svg{display:block;height:30px;width:30px}
      .mm-face::before{content:"";position:absolute;inset:0;border-radius:50%;box-sizing:border-box;pointer-events:none}
      [data-mochi="busy"] .mm-face::before{
        border:2px solid color-mix(in srgb,var(--mm-accent) 17%,transparent);
        border-top-color:var(--mm-accent);border-right-color:var(--mm-accent);
        animation:mm-working-ring 2.6s linear infinite
      }
      .mm-face .mm-busy .mm-hop,.mm-face .mm-busy .mm-sprout,.mm-face .mm-busy .mm-star{animation-duration:1.9s}
      .mm-face .mm-busy .mm-letter,.mm-face .mm-busy .mm-left,.mm-face .mm-busy .mm-right{animation-duration:.95s}
      .mm-face .mm-busy .mm-right{animation-delay:-.475s}
      .mm-count{font:600 10px/14px system-ui,sans-serif;text-align:center;color:white;min-width:14px;
        padding:0 2px;box-sizing:border-box;border-radius:10px;position:absolute;right:-1px;bottom:0;
        background:var(--mm-accent);box-shadow:0 0 0 1.5px var(--dsw-specific-sidebar-fill,#fff)}
      [data-mochi="queued"] .mm-count{background:#f3bf58;color:#4c3515}
      [data-mochi="unknown"] .mm-count{background:#667186}
      @keyframes mm-working-ring{to{transform:rotate(1turn)}}
      @media(prefers-reduced-motion:reduce){.mm-busy *,.mm-face::before{animation:none!important}}
    `;
    const sparkle = '<path class="mm-star" fill="#F8B842" stroke="#BF751C" stroke-width="1.3" d="M81 17Q82 25 89 26Q82 27 81 35Q80 27 73 26Q80 25 81 17Z"/>';

    // One counts-only poll for the whole Harness, independent of the active session.
    const subscribers = new Set();
    let heartbeat, latest, current;
    function refreshActivity() {
      current?.abort();
      current = null;
      if (document.hidden || !subscribers.size) return;
      const request = current = new AbortController();
      const finish = value => {
        if (current !== request) return;
        current = null;
        latest = value;
        for (const notify of subscribers) notify(value);
      };
      const limit = setTimeout(() => { request.abort(); finish(null); }, 3800);
      api('activity', null, request.signal).then(value => {
        finish(Number.isInteger(value?.active) && Number.isInteger(value?.queued) ? value : null);
      }, () => finish(null)).finally(() => clearTimeout(limit));
    }
    function useActivity() {
      const [activity, setActivity] = useState(latest);
      useEffect(() => {
        subscribers.add(setActivity);
        if (subscribers.size === 1) {
          document.addEventListener('visibilitychange', refreshActivity);
          heartbeat = setInterval(refreshActivity, 4500);
          refreshActivity();
        } else setActivity(latest);
        return () => {
          subscribers.delete(setActivity);
          if (!subscribers.size) {
            clearInterval(heartbeat);
            document.removeEventListener('visibilitychange', refreshActivity);
            current?.abort();
            current = latest = undefined;
          }
        };
      }, []);
      return activity;
    }

    // The account panel is optional and varies across DSH builds. Look in
    // the shared foot only, never in chats, task names or settings dialogs.
    // A portal adds a non-interactive avatar without replacing any controls.
    function accountDock(foot) {
      const signedIn = /^(?:signed in (?:to|with) deepseek|已登录\s*deepseek|已登入\s*deepseek)(?:\s|$|[·:：])/i;
      const isAccount = el => [el.getAttribute('aria-label'),el.getAttribute('title'),
        ...Array.from(el.childNodes,n=>n.nodeType===3?n.nodeValue:'')].some(s=>s && signedIn.test(s.trim()));
      const skip = '[hidden],[inert],[aria-hidden="true"],dialog,[role="dialog"],[role="menu"],[data-slot="settings.section"],[data-mochi],.mm-footer-host';
      for (const el of foot.querySelectorAll('button,a,div,span,p,small,strong,[aria-label],[title]')) {
        if (el.closest(skip) || !isAccount(el)) continue;
        // Only join a real horizontal row with room for both targets. On
        // compact widths or another account layout the native row is safer.
        for (let row=el; row && row!==foot; row=row.parentElement) {
          if (row.hasAttribute('data-slot') && row.dataset.slot!=='settings.trigger') break;
          const style=window.getComputedStyle(row);
          if (style.display==='none' || style.visibility==='hidden') break;
          if (!['flex','inline-flex'].includes(style.display) || (style.flexDirection && style.flexDirection!=='row')) continue;
          const rect=row.getBoundingClientRect();
          if (rect.width < 188 || (rect.height && rect.height<34)) continue;
          const gap=parseFloat(style.columnGap)||0;
          const others=[...row.children].filter(child=>!child.matches('[data-mochi],style'));
          const used=others.reduce((width,child)=>width+child.getBoundingClientRect().width,0);
          if (used+34+gap*others.length+(parseFloat(style.paddingLeft)||0)+(parseFloat(style.paddingRight)||0)>rect.width+1) continue;
          return row;
        }
      }
      return null;
    }

    function useAccountDock(anchor, wide) {
      const [dock,setDock]=useState(null);
      React.useLayoutEffect(()=>{
        if (!wide) {setDock(null);return;}
        const outlet=anchor.current?.closest('[data-slot="sidebar.footer.action"]');
        const foot=outlet?.parentElement?.parentElement;
        if (!foot || foot===document.body || foot===document.documentElement) return;
        const sync=()=>setDock(accountDock(foot));
        sync();
        const observer=new window.MutationObserver(records=>{
          if (records.some(r=>!(r.target.parentElement?.closest('[data-mochi]') || r.target.closest?.('[data-mochi]')))) sync();
        });
        observer.observe(foot,{childList:true,subtree:true,characterData:true,attributes:true,
          attributeFilter:['hidden','aria-hidden','aria-label','title']});
        const resize=window.ResizeObserver ? new window.ResizeObserver(sync) : null;
        resize?.observe(foot);
        return ()=>{observer.disconnect();resize?.disconnect();};
      },[wide,anchor]);
      return wide && dock?.isConnected ? dock : null;
    }

    function MochiActivity({ t, footer=false, wide=true }) {
      const anchor=useRef(null);
      const dock=useAccountDock(anchor,footer && wide);
      const activity = useActivity();
      const active = activity?.active || 0, queued = activity?.queued || 0;
      const working = active > 0;
      const state = working ? 'busy' : queued ? 'queued' : activity ? 'idle' : 'unknown';
      const words = [];
      if (working) words.push(t('working').replace('{n}', String(active)));
      if (queued) words.push(t('waiting').replace('{n}', String(queued)));
      const status = words.join(' · ') || t(activity === undefined ? 'checking' : activity ? 'idle' : 'stale');
      const label = 'Mochi: ' + status;
      const size = footer ? 30 : 76;
      const props={role:'status','aria-label':label,'aria-live':'polite','aria-atomic':true,title:label,'data-mochi':state};
      const avatar=h('svg', { xmlns:'http://www.w3.org/2000/svg', viewBox:'0 0 96 96', width:size, height:size, 'aria-hidden':true,
          className:working ? 'mm-busy' : undefined, style:{ display:'block', flexShrink:0 },
          dangerouslySetInnerHTML:{ __html:mascotArt + (working ? sparkle : '') } });
      if (footer) {
        const placement=!wide ? 'rail' : dock ? 'account' : 'row';
        const count=working ? (active>1 ? active : '') : queued || (activity===null ? '?' : '');
        const reading=working && active===1 && !queued ? t('workingOne') :
          !working && queued===1 ? t('queuedOne') : status;
        const badge=h('span',{...props,className:'mm-footer-status','data-placement':placement},
          h('span',{className:'mm-face','aria-hidden':true},avatar,
            count!=='' && placement!=='row' ? h('span',{className:'mm-count'},count>9?'9+':count) : null),
          placement==='row' ? h(React.Fragment,null,h('span',null,'Mochi'),h('span',{className:'mm-footer-reading'},reading)) : null);
        return h('span',{ref:anchor,className:'mm-footer-host'},h('style',null,motionCSS),
          dock ? createPortal(badge,dock) : badge);
      }
      return h('span',{...props,style:{display:'inline-flex',alignItems:'center',gap:12,flexShrink:0,lineHeight:1.3}},
        h('style',null,motionCSS),avatar,h('span', null,
            h('span', { style:{ display:'block', fontSize:18, fontWeight:600, color:'var(--dsw-alias-label-primary)' } }, t('title')),
            h('span', { style:{ display:'block', fontSize:13, marginTop:3, color:working ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-label-secondary)' } }, status)));
    }

    function ProjectPicker({ label, form, setField }) {
      const [projects, setProjects] = useState(null);
      const [problem, setProblem] = useState('');
      const group = ['topic','task'].includes(form.groupBy) ? form.groupBy : 'date';
      const selected = new Set((form.projectWorkspaceIds || '').split(/[\s,]+/).filter(Boolean));
      const rows = [...(projects || [])];
      for (const id of selected) if (!rows.some(row => row.id === id)) rows.push({id, title:label('missingProject') + ': ' + id});
      const change = (id, checked) => {
        if (checked) selected.add(id); else selected.delete(id);
        setField('projectWorkspaceIds', [...selected].join(','));
      };
      return h('div', { style:{ marginBottom:18, fontSize:13 } },
        h('label', { style:{ display:'block' } },
          h('span', { style:labelStyle }, label('groupLabel')),
          h('select', { value:group, style:textStyle, onChange:e => setField('groupBy',e.target.value) },
            [['date','groupDate'],['topic','groupTopic'],['task','groupTask']].map(([value,text]) => h('option',{key:value,value},label(text))))),
        h('div', {style:hintStyle}, label({date:'groupDateHint',topic:'groupTopicHint',task:'groupTaskHint'}[group])),
        group === 'topic' ? h('div',null,h('label', { style:{ display:'block', marginTop:12 } },
          h('span', { style:labelStyle }, label('keywordsLabel')),
          h('input', { type:'text', value:form.projectKeywords ?? '', placeholder:'Acme, Northwind', style:textStyle, onChange:e => setField('projectKeywords',e.target.value) })),
        h('div', {style:hintStyle}, label('keywordsHint')))
          : group === 'date' ? h('div',null,h('label', { style:{ display:'block', marginTop:12 } },
          h('span', { style:labelStyle }, label('zoneLabel')),
          h('input', { type:'text', value:form.timeZone ?? '', placeholder:'America/Vancouver', style:textStyle, onChange:e => setField('timeZone',e.target.value) })),
        h('div', {style:hintStyle}, label('zoneHint'))) : null,
        h('details', { style:{ marginTop:9 }, onToggle:e => {
          if (!e.currentTarget.open) return;
          setProblem('');
          api('projects').then(setProjects, err => setProblem(err.message));
        }},
          h('summary', { style:{ cursor:'pointer', fontWeight:500 } }, label('projects') + ' (' + selected.size + ')'),
          h('div',{style:hintStyle},label('projectHint')),
          problem ? h('div',{role:'alert'},problem) : !projects ? label('loading') : rows.length ? 
            h('div',{style:{ maxHeight:210, overflowY:'auto' }}, rows.map(p => h('label', {key:p.id, style:{display:'flex', alignItems:'baseline', gap:7, padding:'5px 0'}},
              h('input',{ type:'checkbox', checked:selected.has(p.id), onChange:e => change(p.id,e.target.checked) }),
              h('span',{style:{overflowWrap:'anywhere'}}, p.title, p.path ? h('div',{style:hintStyle},p.path) : null)))) : label('noProjects')));
    }

    function fmt(iso) {
      if (!iso) return '—';
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return String(iso);
      return date.toLocaleString();
    }

    function Field({ label, hint, children }) {
      return h('div', { style: { marginBottom: 12 } },
        h('label', { style: { display: 'block' } },
          h('span', { style: labelStyle }, label),
          children),
        hint ? h('div', { style: hintStyle }, hint) : null);
    }

    function Card({ title, children }) {
      // React passes a single child as an element and several as an array;
      // normalise both so a one-child card renders too.
      const content = Array.isArray(children) ? children : (children === undefined || children === null ? [] : [children]);
      return h('section', { style: cardStyle },
        title ? h('h3', { style: { fontSize: 14, fontWeight: 600, margin: '0 0 10px', color: 'var(--dsw-alias-label-primary)' } }, title) : null,
        ...content);
    }

    function MochiSettings({ t }) {
      const label = useCallback(key => {
        const value = t?.(key);
        return value && value !== key ? value : (EN[key] ?? key);
      }, [t]);

      const [status, setStatus] = useState(null);
      const [form, setForm] = useState(null);
      const [handoff, setHandoff] = useState(null);
      const [handoffError, setHandoffError] = useState('');
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState('');
      const [notice, setNotice] = useState('');
      const [busy, setBusy] = useState('');
      const [confirmIssue, setConfirmIssue] = useState(false);
      const [confirmRevoke, setConfirmRevoke] = useState(false);
      const [issueDays, setIssueDays] = useState('7');
      const [issueCount, setIssueCount] = useState('100');
      const [copied, setCopied] = useState('');
      const [modelsCopy, setModelsCopy] = useState(null);
      const [catalog, setCatalog] = useState(null);
      const [catalogError, setCatalogError] = useState('');
      const [modelInfo, setModelInfo] = useState(null);
      const handoffRef = useRef(null);
      const formRef = useRef(null);
      formRef.current = form;

      const loadCatalog = useCallback(async (refresh = false) => {
        try {
          const data = await api('models', { refresh });
          setCatalog(data);
          setCatalogError('');
        } catch (failure) { setCatalogError(failure.message || String(failure)); }
      }, []);

      const loadHandoff = useCallback(async () => {
        try {
          const result = await api('handoff');
          if (result && result.ok) { setHandoff(result); setHandoffError(''); }
          else { setHandoff(null); setHandoffError(result?.error || ''); }
        } catch (failure) { setHandoff(null); setHandoffError(failure.message); }
      }, []);

      const load = useCallback(async ({ adoptForm = false, probe = false, quiet = false, clearError = true } = {}) => {
        if (!quiet) setLoading(true);
        try {
          const next = await api('status', { probe });
          setStatus(next);
          if (clearError) setError('');
          if (adoptForm || formRef.current === null) setForm({ ...next.config });
          return next;
        } catch (failure) {
          setError(failure.message || String(failure));
          return null;
        } finally {
          if (!quiet) setLoading(false);
        }
      }, []);

      useEffect(() => {
        let alive = true;
        (async () => {
          const first = await load({ adoptForm: true, probe: true });
          if (alive) await loadCatalog(false);
        })();
        return () => { alive = false; };
      }, [load, loadCatalog]);
      useEffect(() => {
        const timer = setInterval(() => { if (!document.hidden && !busy) void load({ quiet: true, clearError: false }); }, 6000);
        return () => clearInterval(timer);
      }, [load, busy]);

      const tokenKey = status?.tokens ? `${status.tokens.listId}:${status.tokens.total}:${status.tokens.remaining}:${status.tokens.revokedAt || ''}:${status.tokens.expired === true}:${status.keysReady === true}` : '';
      useEffect(() => {
        if (status?.keysReady && status?.tokens && status.tokens.total > 0 && status.tokens.remaining > 0 && !status.tokens.revokedAt && !status.tokens.expired) void loadHandoff();
        else { setHandoff(null); setHandoffError(''); }
      }, [tokenKey, loadHandoff]);

      const selectedProvider = form?.defaultProvider || '';
      const selectedModel = form?.defaultModel || '';
      const effectiveProvider = selectedProvider || catalog?.default?.provider || '';
      const effectiveModel = selectedModel || catalog?.default?.model || '';
      useEffect(() => {
        if (!catalog || !effectiveProvider || !effectiveModel) { setModelInfo(null); return undefined; }
        let alive = true;
        (async () => {
          try {
            const info = await api('model_info', { provider: effectiveProvider, model: effectiveModel });
            if (alive) setModelInfo(info);
          } catch (failure) {
            if (alive) setModelInfo({ provider: effectiveProvider, model: effectiveModel, efforts: [], error: failure.message });
          }
        })();
        return () => { alive = false; };
      }, [catalog, effectiveProvider, effectiveModel]);

      const setField = (key, value) => setForm(current => ({ ...(current ?? {}), [key]: value }));

      const run = async (name, action, payload, after) => {
        setBusy(name); setNotice(''); setError('');
        try {
          const result = await action(payload);
          if (result && result.ok === false && result.error) setError(result.error);
          else if (result && result.error) setError(result.error);
          if (after) await after(result);
          return result;
        } catch (failure) {
          setError(failure.message || String(failure));
          return null;
        } finally { setBusy(''); }
      };

      const save = async () => {
        setBusy('save'); setNotice(''); setError('');
        try {
          const result = await api('save_settings', { settings: form });
          setNotice(result?.note || label('saved'));
          const next = await load({ adoptForm: true, probe: true, clearError: false });
          if (next?.keysReady && next.tokens && next.tokens.total > 0 && next.tokens.remaining > 0 && !next.tokens.revokedAt && !next.tokens.expired) await loadHandoff();
        } catch (failure) { setError(failure.message || String(failure)); }
        finally { setBusy(''); }
      };

      const act = (name, action, payload) => run(name, () => api(action, payload || {}), null, async () => { await load({ adoptForm: false, probe: true, clearError: false }); });

      const issue = async () => {
        if (!confirmIssue) { setConfirmIssue(true); setNotice(''); return; }
        setConfirmIssue(false);
        setBusy('issue'); setNotice(''); setError('');
        try {
          const result = await api('issue_tokens', { days: Number(issueDays) || 7, count: Number(issueCount) || 100, confirm: true });
          setNotice(label('issued').replace('{expires}', fmt(result.expiresAt)));
          await load({ adoptForm: false, clearError: false });
          await loadHandoff();
        } catch (failure) { setError(failure.message || String(failure)); }
        finally { setBusy(''); }
      };

      const revoke = async () => {
        if (!confirmRevoke) { setConfirmRevoke(true); setNotice(''); return; }
        setConfirmRevoke(false);
        setBusy('revoke'); setNotice(''); setError('');
        try {
          await api('revoke_tokens', { confirm: true });
          setNotice(label('revoked'));
          await load({ adoptForm: false, clearError: false });
          setHandoff(null);
        } catch (failure) { setError(failure.message || String(failure)); }
        finally { setBusy(''); }
      };

      const writeClipboard = async text => {
        try {
          if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
        } catch { /* the caller has another way */ }
        return false;
      };

      const copyModels = async () => {
        setBusy('models'); setError(''); setNotice(''); setModelsCopy(null);
        try {
          const result = await api('model_list');
          let ok = await writeClipboard(result.text);
          if (!ok) {
            const area = document.createElement('textarea');
            area.value = result.text;
            document.body.appendChild(area);
            area.select();
            try { ok = document.execCommand('copy'); } catch { ok = false; }
            area.remove();
          }
          setModelsCopy(ok ? { count: result.count } : { text: result.text });
        } catch (failure) { setError(failure.message || String(failure)); }
        finally { setBusy(''); }
      };

      const copyHandoff = async () => {
        let ok = await writeClipboard(handoff?.text ?? '');
        if (!ok && handoffRef.current) {
          try { handoffRef.current.focus(); handoffRef.current.select(); ok = document.execCommand('copy'); } catch { ok = false; }
        }
        setCopied(ok ? 'copied' : 'failed');
        setTimeout(() => setCopied(''), 3500);
      };

      const downloadKeys = async () => {
        setBusy('download'); setError('');
        try {
          const result = await api('download_keys');
          const blob = new Blob([result.content], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const anchor = document.createElement('a');
          anchor.href = url;
          anchor.download = result.filename || 'mochi-keys.json';
          document.body.appendChild(anchor);
          anchor.click();
          anchor.remove();
          setTimeout(() => URL.revokeObjectURL(url), 2000);
          setNotice(label('downloaded'));
        } catch (failure) {
          setError(label('downloadFailed').replace('{message}', failure.message || String(failure)));
        } finally { setBusy(''); }
      };

      if (loading && !status && !error) return h('div', { style: { padding: 24, fontSize: 13, color: 'var(--dsw-alias-label-secondary)' } }, label('loading'));
      if (!status && error) {
        return h('div', { style: { padding: 24, fontSize: 13 } },
          h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', marginBottom: 10 } }, label('sectionError').replace('{message}', error)),
          h('button', { type: 'button', onClick: () => load({ adoptForm: true, probe: true }), style: btn(true) }, label('retryApi')));
      }
      if (!status || !form) return null;

      const mailbox = status.mailbox || '';
      const signedIn = status.mailboxState?.signedIn === true;
      const mailboxMatches = status.mailboxMatches === true;
      const login = status.login;
      const tokens = status.tokens;
      const opts = { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' };
      const err = error ? h('div', { role: 'alert', 'aria-live': 'assertive', style: { margin: '8px 0', fontSize: 12, color: 'var(--dsw-alias-state-error-primary)' } }, label('sectionError').replace('{message}', error)) : null;
      const note = notice ? h('div', { role: 'status', 'aria-live': 'polite', style: { margin: '8px 0', fontSize: 12, color: 'var(--dsw-alias-state-success-primary)' } }, notice) : null;

      const modeValue = form.defaultPreset ?? '';
      const modes = status.availableModes ?? [];
      const modeOptions = [
        h('option', { key: '__default', value: '' }, label('modePlugin')),
        ...modes.map(id => h('option', { key: id, value: id }, id)),
      ];
      if (modeValue && !modes.includes(modeValue)) modeOptions.push(h('option', { key: modeValue, value: modeValue }, modeValue));

      const modelSelectValue = selectedProvider && selectedModel ? `${selectedProvider}/${selectedModel}` : '';
      const providers = catalog?.providers ?? [];
      const defaultRoute = catalog?.default?.provider && catalog?.default?.model ? ` (${catalog.default.provider}/${catalog.default.model})` : '';
      const modelOptions = [
        h('option', { key: '__dsh_default', value: '' }, `${label('modelDshDefault')}${defaultRoute}`),
      ];
      for (const provider of providers) {
        modelOptions.push(h('optgroup', { key: provider.id, label: provider.name },
          provider.models.map(model => h('option', { key: `${provider.id}/${model.id}`, value: `${provider.id}/${model.id}` },
            model.name === model.id ? model.name : `${model.name} (${model.id})`))));
      }
      if (modelSelectValue && !providers.some(provider => provider.models.some(model => `${provider.id}/${model.id}` === modelSelectValue))) {
        modelOptions.push(h('option', { key: '__current_model', value: modelSelectValue }, modelSelectValue));
      }
      const effortValue = form.defaultEffort || '';
      const effortsList = modelInfo && modelInfo.provider === effectiveProvider && modelInfo.model === effectiveModel ? (modelInfo.efforts ?? []) : [];
      const effortOptions = [
        h('option', { key: '__model_default', value: '' }, label('effortDefault')),
        ...effortsList.map(effort => h('option', { key: effort.id, value: effort.id }, effort.name === effort.id ? effort.id : `${effort.name} (${effort.id})`)),
      ];
      if (effortValue && !effortsList.some(effort => effort.id === effortValue)) {
        effortOptions.push(h('option', { key: `__current_effort`, value: effortValue }, effortValue));
      }
      const chooseModel = value => {
        if (!value) {
          setForm(current => ({ ...(current ?? {}), defaultProvider: '', defaultModel: '', defaultEffort: '' }));
          return;
        }
        const slash = value.indexOf('/');
        if (slash <= 0) return;
        const provider = value.slice(0, slash);
        const model = value.slice(slash + 1);
        setForm(current => ({ ...(current ?? {}), defaultProvider: provider, defaultModel: model, defaultEffort: '' }));
      };

      return h('div', { style: { padding: '4px 0 32px', maxWidth: 780 } },
        h('div', { style: { marginBottom: 16 } },
          h(MochiActivity, { t:label }),
          h('div', { style: { fontSize: 13, color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.55, marginBottom: 10 } }, label('intro')),
          h('ol', { style: { margin: 0, paddingLeft: 20, fontSize: 12, color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.7 } },
            h('li', null, label('how1')), h('li', null, label('how2')), h('li', null, label('how3')))),

        err, note,

        h(Card, { title: label('sectionMailbox') },
          !mailbox ? h('div', { style: { fontSize: 13, marginBottom: 10, color: 'var(--dsw-alias-label-secondary)' } }, label('notConfigured')) : null,
          signedIn
            ? h('div', { style: { fontSize: 13, marginBottom: 8, color: mailboxMatches ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-state-error-primary)' } },
              mailboxMatches ? label('signedInAs').replace('{account}', status.mailboxState.account || mailbox)
                : label('signedInMismatch').replace('{account}', status.mailboxState.account || '?').replace('{mailbox}', mailbox))
            : h('div', { style: { fontSize: 13, marginBottom: 8, color: 'var(--dsw-alias-label-secondary)' } }, mailbox ? label('notSignedIn') : ''),
          login ? h('div', { style: { padding: '12px 14px', borderRadius: 8, border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-base)', marginBottom: 12 } },
            h('div', { style: { fontSize: 13, fontWeight: 600, marginBottom: 6, color: 'var(--dsw-alias-label-primary)' } }, label('signInWaiting')),
            h('div', { style: { fontSize: 13, marginBottom: 6, lineHeight: 1.6, color: 'var(--dsw-alias-label-primary)' } },
              label('signInCode').replace('{link}', login.verificationUri || 'https://login.microsoft.com/device'),
              h('div', { style: { fontSize: 22, fontWeight: 700, letterSpacing: 3, margin: '8px 0', fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace' } }, login.userCode || ''),
              h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)' } }, label('signInCodeHelp').replace('{mailbox}', mailbox)),
              signedIn ? h('div', { style: { fontSize: 12, marginTop: 6, color: 'var(--dsw-alias-label-secondary)' } }, label('signInReplacing')) : null),
            h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
              login.verificationUri ? h('a', { href: login.verificationUri, target: '_blank', rel: 'noreferrer noopener', style: { ...btn(true), textDecoration: 'none', display: 'inline-block' } }, 'Open Microsoft sign-in →') : null)) : null,
          signedIn && status.switchError ? h('div', { role: 'alert', style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary)', marginBottom: 8, lineHeight: 1.5 } },
            label('signInKept').replace('{reason}', () => status.switchError)) : null,
          signedIn && mailboxMatches && status.signInAppChanged && !login ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)', marginBottom: 8, lineHeight: 1.5 } },
            label('signInAppChanged')) : null,
          status.loginPaused ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary)', marginBottom: 8, lineHeight: 1.5 } }, status.mailboxState?.error || 'Sign-in paused. Save or connect again.') : null,
          status.polling?.lastError ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary)', marginBottom: 8 } }, status.polling.lastError) : null,
          h('div', { style: opts },
            h('button', { type: 'button', style: btn(true), disabled: busy !== '' || !mailbox, onClick: () => act('start', 'signin_start') }, label('connect')),
            login ? h('button', { type: 'button', style: btn(false), disabled: busy !== '', onClick: () => act('poll', 'signin_poll') }, label('checkSignIn')) : null,
            h('button', { type: 'button', style: btn(false), disabled: busy !== '' || !mailbox || !signedIn, onClick: () => act('poll', 'poll_now') }, label('pollNow')),
            signedIn ? h('button', { type: 'button', style: btn(false), disabled: busy !== '', onClick: () => act('signout', 'signout') }, label('signOut')) : null,
            h('button', { type: 'button', style: btn(false), disabled: busy !== '', onClick: () => load({ probe: true }) }, label('refresh'))),
          h('div', { style: hintStyle }, status.polling?.lastInboxAt ? label('lastChecked').replace('{time}', fmt(status.polling.lastInboxAt)) : label('neverChecked'))),

        h(Card, { title: label('sectionSettings') },
          h(Field, { label: label('mailboxLabel'), hint: label('mailboxHint') },
            h('input', { type: 'email', value: form.mailboxAddress ?? '', placeholder: 'mochi-tasks@outlook.com', style: textStyle, onChange: e => setField('mailboxAddress', e.target.value) })),
          h(Field, { label: label('allowLabel'), hint: label('allowHint') },
            h('textarea', { rows: 4, value: form.allowFrom ?? '', placeholder: 'you@example.com', style: { ...textStyle, fontFamily: 'ui-monospace, Consolas, monospace' }, onChange: e => setField('allowFrom', e.target.value) })),
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0 16px' } },
            h(Field, { label: label('subjectLabel'), hint: label('subjectHint').replace('{tag}', (form.subjectTag || 'DESKTOP-TASK').toUpperCase()) },
              h('input', { type: 'text', value: form.subjectTag ?? '', style: textStyle, onChange: e => setField('subjectTag', e.target.value) })),
            h(Field, { label: label('rootLabel'), hint: label('rootHint') },
              h('input', { type: 'text', value: form.tasksRoot ?? '', placeholder: 'Default: Desktop/Mochi Tasks', style: textStyle, onChange: e => setField('tasksRoot', e.target.value) })),
            h(Field, { label: label('modeLabel'), hint: label('modeHint') },
              h('select', { value: modeValue, style: textStyle, onChange: e => setField('defaultPreset', e.target.value) }, modeOptions)),
            h(Field, { label: label('pollLabel') },
              h('input', { type: 'number', min: 1, max: 1440, value: form.pollMinutes ?? 1, style: textStyle, onChange: e => setField('pollMinutes', e.target.value) }))),
          h(ProjectPicker, { label, form, setField }),
          h('div', null,
            h(Field, { label: label('modelLabel'), hint: label('modelHint') },
              h('select', { value: modelSelectValue, style: textStyle, disabled: busy !== '', onChange: e => chooseModel(e.target.value) }, modelOptions)),
            !catalog && !catalogError ? h('div', { style: hintStyle }, label('modelLoading')) : null,
            catalogError ? h('div', { role: 'alert', style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary)', marginBottom: 10 } },
              label('modelFailed').replace('{message}', catalogError), ' ',
              h('button', { type: 'button', style: btn(false), onClick: () => loadCatalog(true) }, label('modelRetry'))) : null,
            h(Field, { label: label('effortLabel') },
              h('select', { value: effortValue, style: textStyle, onChange: e => setField('defaultEffort', e.target.value) }, effortOptions))),
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0 16px' } },
            h(Field, { label: label('maxTasksLabel') },
              h('input', { type: 'number', min: 0, max: 10000, value: form.maxTasksPerHour ?? 30, style: textStyle, onChange: e => setField('maxTasksPerHour', e.target.value) })),
            h(Field, { label: label('maxAttachLabel') },
              h('input', { type: 'number', min: 0, max: 100, value: form.maxAttachments ?? 20, style: textStyle, onChange: e => setField('maxAttachments', e.target.value) }))),
          [['autoSignIn', 'autoSignIn'], ['replyOnAccept', 'replyAccept'], ['replyOnComplete', 'replyComplete']].map(([key, text]) =>
            h('label', { key, style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, fontSize: 13, color: 'var(--dsw-alias-label-primary)' } },
              h('input', { type: 'checkbox', checked: form[key] !== false, onChange: e => setField(key, e.target.checked) }),
              h('span', null, label(text)))),
          h('div', { style: { marginBottom: 14 } },
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--dsw-alias-label-primary)' } },
              h('input', { type: 'checkbox', checked: form.shareModels !== false, onChange: e => setField('shareModels', e.target.checked) }),
              h('span', null, label('shareModels'))),
            h('div', { style: hintStyle }, label('shareModelsHint'))),
          form.shareModels !== false ? h('div', { style: { marginBottom: 14 } },
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--dsw-alias-label-primary)' } },
              h('input', { type: 'checkbox', checked: form.agentEffort !== false, onChange: e => setField('agentEffort', e.target.checked) }),
              h('span', null, label('agentEffort'))),
            h('div', { style: hintStyle }, label('agentEffortHint'))) : null,
          h(Field, { label: label('sigLabel'), hint: label('sigHint') },
            h('textarea', { rows: 3, value: form.mochiSignature ?? '', style: { ...textStyle, fontFamily: 'ui-monospace, Consolas, monospace' }, onChange: e => setField('mochiSignature', e.target.value) })),
          h('details', { open: Boolean(status.config?.clientId || status.config?.tenant) || undefined, style: { marginBottom: 14 } },
            h('summary', { style: { cursor: 'pointer', fontSize: 13, color: 'var(--dsw-alias-label-secondary)' } }, label('sectionAdvanced')),
            h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0 16px', marginTop: 10 } },
              h(Field, { label: label('clientIdLabel') },
                h('input', { type: 'text', value: form.clientId ?? '', placeholder: label('clientIdBuiltIn'), style: textStyle, onChange: e => setField('clientId', e.target.value) })),
              h(Field, { label: label('tenantLabel') },
                h('input', { type: 'text', value: form.tenant ?? '', style: textStyle, onChange: e => setField('tenant', e.target.value) }))),
            h('div', { style: hintStyle }, label('clientIdHint'))),
          err, note,
          h('button', { type: 'button', style: btn(true), disabled: busy !== '', onClick: save }, busy === 'save' ? label('saving') : label('save'))),

        h(Card, { title: label('sectionTokens') },
          h('div', { style: { fontSize: 13, lineHeight: 1.6, marginBottom: 8, color: 'var(--dsw-alias-label-primary)' } }, label('tokensHint')),
          !tokens ? h('div', { style: { fontSize: 13, marginBottom: 10, color: 'var(--dsw-alias-label-secondary)' } }, label('tokensNone'))
            : h('div', { style: { fontSize: 13, marginBottom: 8, lineHeight: 1.6 } },
              label('tokensSummary')
                .replace('{short}', String(tokens.listId).slice(0, 8))
                .replace('{remaining}', String(tokens.remaining))
                .replace('{total}', String(tokens.total))
                .replace('{expires}', fmt(tokens.expiresAt)),
              tokens.expired ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', marginTop: 4 } }, label('tokensExpired')) : null,
              tokens.revokedAt ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', marginTop: 4 } }, label('tokensRevoked')) : null),
          tokens && tokens.total > 0 && tokens.remaining > 0 && !tokens.expired && !tokens.revokedAt
            ? (status.keysReady ? h('div', { style: { marginBottom: 12 } },
              h('div', { style: opts },
                h('button', { type: 'button', style: btn(true), disabled: busy !== '', onClick: downloadKeys }, label('downloadKeys'))),
              h('div', { style: hintStyle }, label('downloadHint')))
              : h('div', { style: { ...hintStyle, marginBottom: 12 } }, label('keysGone')))
            : null,
          status.keyFileOnDisk ? h('div', { role: 'alert', style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary)', marginBottom: 10, lineHeight: 1.5 } }, label('keyFile').replace('{path}', status.keyFileOnDisk)) : null,
          form.shareModels !== false ? h('div', { style: { marginBottom: 12 } },
            h('div', { style: opts },
              h('button', { type: 'button', style: btn(false), disabled: busy !== '', onClick: copyModels }, label('copyModels')),
              modelsCopy?.count ? h('span', { role: 'status', 'aria-live': 'polite', style: { fontSize: 12, color: 'var(--dsw-alias-state-success-primary)' } }, label('modelsCopied').replace('{n}', String(modelsCopy.count))) : null),
            modelsCopy?.text ? h('div', { style: { marginTop: 8 } },
              h('div', { role: 'alert', style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary)', marginBottom: 6 } }, label('modelsManual')),
              h('textarea', { readOnly: true, rows: 6, value: modelsCopy.text, onFocus: e => e.target.select(), style: { ...textStyle, fontFamily: 'ui-monospace, Consolas, monospace', fontSize: 11, whiteSpace: 'pre' } })) : null,
            h('div', { style: hintStyle }, label('copyModelsHint'))) : null,
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '0 16px', marginBottom: 6 } },
            h(Field, { label: label('daysLabel') },
              h('input', { type: 'number', min: 1, max: 365, value: issueDays, style: textStyle, onChange: e => setIssueDays(e.target.value) })),
            h(Field, { label: label('countLabel') },
              h('input', { type: 'number', min: 1, max: 500, value: issueCount, style: textStyle, onChange: e => setIssueCount(e.target.value) }))),
          confirmIssue ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary)', marginBottom: 8, lineHeight: 1.5 } }, label('issueConfirm')) : null,
          h('div', { style: opts },
            h('button', { type: 'button', style: btn(true), disabled: busy !== '', onClick: issue }, label('issue')),
            tokens && tokens.total > 0 ? h('button', { type: 'button', style: btn(false), disabled: busy !== '', onClick: revoke }, label('revoke')) : null),
          confirmRevoke ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary)', marginTop: 8, lineHeight: 1.5 } }, label('revokeConfirm')) : null),

        h(Card, { title: label('sectionHandoff') },
          h('div', { style: { fontSize: 13, lineHeight: 1.6, marginBottom: 8, color: 'var(--dsw-alias-label-primary)' } }, label('handoffIntro')),
          h('div', { style: { fontSize: 12, lineHeight: 1.55, marginBottom: 10, padding: '8px 10px', borderRadius: 6, border: '1px solid var(--dsw-alias-border-l2)', color: 'var(--dsw-alias-state-error-primary)' } }, label('handoffWarn')),
          handoffError
            ? h('div', { role: 'alert', style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary)', marginBottom: 8 } }, handoffError)
            : !handoff ? h('div', { style: { fontSize: 13, color: 'var(--dsw-alias-label-secondary)' } }, label('handoffNone'))
            : h('div', null,
              h('textarea', {
                ref: handoffRef, readOnly: true, value: handoff.text ?? '', rows: 12,
                style: { ...textStyle, fontFamily: 'ui-monospace, Consolas, monospace', fontSize: 11, lineHeight: 1.45, whiteSpace: 'pre', overflow: 'auto' },
              }),
              h('div', { style: { ...opts, marginTop: 8 } },
                h('button', { type: 'button', style: btn(true), onClick: copyHandoff }, label('copyHandoff')),
                copied === 'copied' ? h('span', { role: 'status', 'aria-live': 'polite', style: { fontSize: 12, color: 'var(--dsw-alias-state-success-primary)' } }, label('copied')) : null,
                copied === 'failed' ? h('span', { role: 'alert', style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary)' } }, label('copyFailed')) : null),
              h('div', { style: hintStyle }, label('handoffPath').replace('{dir}', status.handoffDir || '~/Mochi Handoff')))),

        h(Card, { title: label('sectionTasks') },
          !status.tasks || status.tasks.length === 0 ? h('div', { style: { fontSize: 13, color: 'var(--dsw-alias-label-secondary)' } }, label('tasksNone'))
            : h('div', { style: { fontSize: 12, lineHeight: 1.7 } },
              status.tasks.map(task => h('div', { key: task.id, style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'baseline', padding: '4px 0', borderBottom: '1px solid var(--dsw-alias-border-l1)' } },
                h('span', { style: { fontWeight: 500, color: 'var(--dsw-alias-label-primary)' } }, task.title),
                task.workspaceTitle && task.workspace ? h('span',{style:{color:'var(--dsw-alias-label-secondary)',overflowWrap:'anywhere'}},
                  label(task.isFollowUp ? 'resumed' : task.reusedWorkspace ? 'reused' : 'fresh') + ' · ' + task.workspaceTitle) : null,
                h('span', { style: { color: task.status === 'failed' ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-label-secondary)' } }, task.status),
                task.tokenId ? h('span', { style: { color: 'var(--dsw-alias-label-secondary)' } }, `#${task.tokenId}`) : null,
                h('span', { style: { color: 'var(--dsw-alias-label-secondary)' } }, fmt(task.createdAt)))))));
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => {
          const disposers = [
            ctx.locale.register(NS, 'en', EN),
            ctx.locale.register(NS, 'zh', ZH),
          ];
          return () => { for (const dispose of disposers) dispose(); };
        }, 'mochi-mail: dictionaries');
        const t = ctx.locale.bind(NS);
        ctx.effect(() => ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name:'sidebar.footer.action',id:'mochi-activity',order:90,locale:NS,inject:()=>({}),
        }, ({wide=true}) => h(MochiActivity,{t,footer:true,wide}))), 'mochi-mail: Harness-wide activity');
        ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'mochi-mail',
          order: 42,
          label: () => t('nav'),
        }, () => h(MochiSettings, { t }))), 'mochi-mail: settings section');
      },
    };
  },
});
