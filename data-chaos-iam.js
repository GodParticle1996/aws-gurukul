/* 🎲 Chaos deck 'iam' — Beginner level iam. Engine: chaos.js. Faisla awscli.js ke mini IAM evaluator se
   (simulate-principal-policy: default deny → Allow → explicit Deny sabse upar).
   Kahani: purana CI user "ci-invoices" sirf shopkaro-invoices bucket mein invoices padhta/likhta hai.
   Swasth base: customer managed policy invoices-rw (Get/Put objects par, ListBucket bucket par) + group deployers ka
   guardrail (Deny s3:DeleteBucket). Probe (base par): zaroori actions allowed · archive bucket, iam:CreateUser,
   DeleteBucket denied · koi inline policy nahi.
   Har card EK badlaav (simulator par chala ke dekha, 2026-11-27):
     inline-freeze      PutObject → explicitDeny (inline "temp-freeze" incident ke baad bachi)
     admin-attached     archive GetObject aur iam:CreateUser → allowed
     wildcard-resource  archive bucket GetObject → allowed (Resource shopkaro-invoices*)
     listbucket-arn     ListBucket bucket par → implicitDeny (Resource objects wala /*)
     policy-detached    Get/Put/List → implicitDeny (invoices-rw juda hi nahi) */
(function () {
  const A = '123456789012', USER = 'ci-invoices', BUCKET = 'shopkaro-invoices';
  const POLICY_ARN = `arn:aws:iam::${A}:policy/invoices-rw`, USER_ARN = `arn:aws:iam::${A}:user/${USER}`;
  const reviewed = () => ({ Version: '2012-10-17', Statement: [
    { Sid: 'InvoiceObjects', Effect: 'Allow', Action: ['s3:GetObject', 's3:PutObject'], Resource: `arn:aws:s3:::${BUCKET}/*` },
    { Sid: 'InvoiceList', Effect: 'Allow', Action: 's3:ListBucket', Resource: `arn:aws:s3:::${BUCKET}` }] });
  const user = a => a.users.find(u => u.name === USER);
  const policy = a => a.policies.find(p => p.arn === POLICY_ARN);
  // Expand the three reviewed grants so statement order, Sid and grouping do not affect the result.
  function grants(doc) {
    const pairs = new Set();
    for (const st of [].concat(doc?.Statement || [])) {
      if (st.Effect !== 'Allow' || Object.keys(st).some(k => !['Sid', 'Effect', 'Action', 'Resource'].includes(k))) return [];
      for (const action of [].concat(st.Action)) for (const resource of [].concat(st.Resource)) pairs.add(action.toLowerCase() + ' ' + resource);
    }
    return [...pairs].sort();
  }
  const expected = grants(reviewed());
  function healthy(a) {
    const u = user(a), g = a.groups.find(g => g.name === 'deployers'), actual = grants(policy(a)?.document);
    return u?.attachedPolicies.length === 1 && u.attachedPolicies[0] === 'invoices-rw' && !Object.keys(u.inline || {}).length &&
      u.groups.length === 1 && u.groups[0] === 'deployers' && !g?.attachedPolicies?.length && Object.keys(g?.inline || {}).length === 1 &&
      g?.inline?.['no-bucket-delete']?.Statement.some(s => s.Effect === 'Deny' && s.Action === 's3:DeleteBucket' && s.Resource === '*') &&
      actual.length === expected.length && actual.every((grant, i) => grant === expected[i]);
  }
  const arg = (args, key) => args.includes(key) ? args[args.indexOf(key) + 1] : undefined;
  const H1 = 'Runbook ke teeno probe chalao: zaroori actions (allowed?), mana actions (denied?), aur user par kya-kya juda hai. Kaunsa jawab galat hai?';
  const simAllow1 = `aws iam simulate-principal-policy --policy-source-arn ${USER_ARN} --action-names s3:GetObject s3:PutObject --resource-arns arn:aws:s3:::${BUCKET}/2026/inv-2201.pdf`;
  const simAllow2 = `aws iam simulate-principal-policy --policy-source-arn ${USER_ARN} --action-names s3:ListBucket --resource-arns arn:aws:s3:::${BUCKET}`;
  const simDeny = `aws iam simulate-principal-policy --policy-source-arn ${USER_ARN} --action-names s3:GetObject --resource-arns arn:aws:s3:::${BUCKET}-archive/2019/old.pdf`;
  const simDenyIam = `aws iam simulate-principal-policy --policy-source-arn ${USER_ARN} --action-names iam:CreateUser`;
  const listAttached = `aws iam list-attached-user-policies --user-name ${USER}`;
  const listInline = `aws iam list-user-policies --user-name ${USER}`;
  const getVersion = `aws iam get-policy-version --policy-arn ${POLICY_ARN} --version-id v2`;
  const newVersion = `aws iam create-policy-version --policy-arn ${POLICY_ARN} --policy-document file://invoices-rw-reviewed.json --set-as-default`;

  AG.chaos.addDeck({
    id: 'iam', title: 'IAM access deck',
    account: {
      region: 'ap-south-1', callerIdentity: { Account: A, UserId: 'AIDASECURITYREVIEW', Arn: `arn:aws:iam::${A}:user/security-review` },
      users: [{ name: USER, arn: USER_ARN, groups: ['deployers'], mfa: false, attachedPolicies: ['invoices-rw'], inline: {}, lastActive: '2026-11-26',
        keys: [{ id: 'AKIAQX7CIINVOICES01', status: 'Active', created: '2026-08-01T09:00:00Z' }] }],
      groups: [{ name: 'deployers', users: [USER], inline: { 'no-bucket-delete': { Version: '2012-10-17', Statement: [{ Effect: 'Deny', Action: 's3:DeleteBucket', Resource: '*' }] } } }],
      policies: [{ name: 'invoices-rw', arn: POLICY_ARN, type: 'Customer Managed', attached: 1, defaultVersion: 'v2', versions: 2, document: reviewed(),
        versionDocs: { v1: { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: 's3:GetObject', Resource: `arn:aws:s3:::${BUCKET}/*` }] } } }],
      roles: [],
    },
    files: {
      'invoices-rw-reviewed.json': { desc: 'Review kiya invoices-rw (least privilege)', content: JSON.stringify(reviewed(), null, 2) },
    },
    read: (d, c, sim, card) => {
      if (arg(sim.readArgs, '--policy-source-arn') !== USER_ARN) return false;
      return d?.EvaluationResults?.some(r => {
        if (card.id === 'admin-attached' || card.id === 'wildcard-resource') {
          const archive = r.EvalActionName === 's3:GetObject' && r.EvalResourceName.startsWith('arn:aws:s3:::' + BUCKET + '-archive/');
          return r.EvalDecision.endsWith('Deny') && (archive || (card.id === 'admin-attached' && r.EvalActionName === 'iam:CreateUser'));
        }
        if (r.EvalDecision !== 'allowed') return false;
        if (card.id === 'listbucket-arn') return r.EvalActionName === 's3:ListBucket' && r.EvalResourceName === 'arn:aws:s3:::' + BUCKET;
        return r.EvalActionName === 's3:PutObject' && r.EvalResourceName.startsWith('arn:aws:s3:::' + BUCKET + '/');
      });
    },
    responses: [
      { re: /^aws iam create-policy-version(?:\s|$)/, options: 'policy-arn policy-document set-as-default! no-set-as-default!', out: (sim, m) => {
        const args = m.args, p = sim.account.policies.find(x => x.arn === arg(args, '--policy-arn'));
        if (!p) return 'An error occurred (NoSuchEntity) when calling the CreatePolicyVersion operation.';
        if (args.includes('--set-as-default') && args.includes('--no-set-as-default')) return 'aws: error: choose one default-version flag';
        const raw = arg(args, '--policy-document');
        let doc;
        try { doc = JSON.parse(raw?.startsWith('file://') ? sim.files[raw.slice(7)]?.content : raw); } catch { /* reject below */ }
        if (!doc?.Statement || ![].concat(doc.Statement).length || ![].concat(doc.Statement).every(st =>
          ['Allow', 'Deny'].includes(st?.Effect) && [].concat(st.Action || []).length && [].concat(st.Action).every(x => typeof x === 'string') &&
          [].concat(st.Resource || []).length && [].concat(st.Resource).every(x => typeof x === 'string')))
          return 'An error occurred (MalformedPolicyDocument) when calling the CreatePolicyVersion operation.';
        p.versionDocs[p.defaultVersion] = p.document;
        if (Object.keys(p.versionDocs).length >= 5) return 'An error occurred (LimitExceeded) when calling the CreatePolicyVersion operation: delete a nondefault version first.';
        const v = 'v' + (++p.versions), isDefault = args.includes('--set-as-default');
        p.versionDocs[v] = doc;
        (p.versionDates ||= {})[v] = '2026-11-27T05:20:00Z';
        if (isDefault) { p.document = p.versionDocs[v]; p.defaultVersion = v; }
        return JSON.stringify({ PolicyVersion: { VersionId: v, IsDefaultVersion: isDefault, CreateDate: '2026-11-27T05:20:00Z' } }, null, 4);
      } },
      { re: /^aws iam (delete-policy-version|set-default-policy-version)(?:\s|$)/, options: 'policy-arn version-id', out: (sim, m) => {
        const p = sim.account.policies.find(x => x.arn === arg(m.args, '--policy-arn')), v = arg(m.args, '--version-id');
        if (!p || (v !== p.defaultVersion && !Object.hasOwn(p.versionDocs, v))) return 'An error occurred (NoSuchEntity) when calling the IAM operation.';
        if (m.args[2] === 'delete-policy-version') {
          if (v === p.defaultVersion) return 'An error occurred (DeleteConflict) when calling the DeletePolicyVersion operation.';
          delete p.versionDocs[v];
        } else if (v !== p.defaultVersion) {
          p.versionDocs[p.defaultVersion] = p.document;
          p.document = p.versionDocs[v]; p.defaultVersion = v;
        }
        return '';
      } },
      { re: /^aws iam get-policy-version(?:\s|$)/, options: 'policy-arn version-id', out: (sim, m) => {
        const cmd = m.input, arnM = cmd.match(/--policy-arn\s+(\S+)/), vM = cmd.match(/--version-id\s+(\S+)/);
        const p = arnM && sim.account.policies.find(x => x.arn === arnM[1]);
        if (!p) return 'An error occurred (NoSuchEntity) when calling the GetPolicyVersion operation: Policy does not exist.';
        if (!vM || !/^v[1-9]\d*$/.test(vM[1])) return 'aws: error: --version-id must specify a policy version';
        const v = vM[1], doc = v === p.defaultVersion ? p.document : p.versionDocs[v];
        if (!doc) return `An error occurred (NoSuchEntity) when calling the GetPolicyVersion operation: Policy ${p.arn} version ${v} does not exist or is not attachable.`;
        return JSON.stringify({ PolicyVersion: { Document: doc, VersionId: v, IsDefaultVersion: v === p.defaultVersion, CreateDate: p.versionDates?.[v] || '2026-11-20T10:00:00Z' } }, null, 4);
      } },
      { re: /^aws iam get-policy(?:\s|$)/, options: 'policy-arn', out: (sim, m) => {
        const arnM = m.input.match(/--policy-arn\s+(\S+)/), p = arnM && sim.account.policies.find(x => x.arn === arnM[1]);
        if (!p) return 'An error occurred (NoSuchEntity) when calling the GetPolicy operation: Policy does not exist.';
        return JSON.stringify({ Policy: { PolicyName: p.name, Arn: p.arn, DefaultVersionId: p.defaultVersion, AttachmentCount: sim.account.users.filter(u => u.attachedPolicies?.includes(p.name)).length, IsAttachable: true } }, null, 4);
      } },
      { re: /^aws iam list-user-policies(?:\s|$)/, options: 'user-name', out: (sim, m) => {
        const u = sim.account.users.find(u => u.name === arg(m.args, '--user-name'));
        return u ? JSON.stringify({ PolicyNames: Object.keys(u.inline || {}) }, null, 4) : 'An error occurred (NoSuchEntity) when calling the ListUserPolicies operation.';
      } },
    ],
    alert: '<b>📟 12:30 — ShopKaro security review.</b> Kal raat CI pipeline ke IAM permissions ek naye template se dobara lage. Aaj review mein ek jawab galat hai. <b>Ek</b> setting galat hai. Shuru: <code>cat runbook.md</code>.',
    placeholder: 'cat runbook.md   (phir: aws iam simulate-principal-policy …)',
    runbook: `# CI user "ci-invoices" — access review
1. Zaroori kaam (allowed aana chahiye):
   ${simAllow1}
   ${simAllow2}
2. Mana kaam (denied aana chahiye — archive bucket aur IAM ko chhoona nahi):
   ${simDeny}
   ${simDenyIam}
3. User ka sirf deployers group ho. Group par sirf DeleteBucket Deny rakho. User par kya juda hai:
   ${listAttached}      → sirf invoices-rw
   ${listInline}             → koi inline policy nahi
   aws iam get-policy --policy-arn ${POLICY_ARN}   (DefaultVersionId)
   ${getVersion}   (v2 shuru ka default hai. Badlaav ke baad naya DefaultVersionId do.)
Badlaav:  aws iam attach-user-policy | detach-user-policy --user-name ${USER} --policy-arn <ARN>
          aws iam delete-user-policy --user-name ${USER} --policy-name <naam>
          ${newVersion}
Version banakar baad mein set-default-policy-version bhi chala sakte ho. Paanch versions ho gaye toh purana nondefault delete-policy-version se hatao.
Niyam:    ek baar mein EK badlaav, phir simulate dobara. EvalDecision aur MatchedStatements dono padho.`,
    cards: [
      { id: 'inline-freeze', title: 'User par "temp-freeze" naam ki inline Deny policy reh gayi',
        break: a => { user(a).inline['temp-freeze'] = { Version: '2012-10-17', Statement: [{ Effect: 'Deny', Action: 's3:PutObject', Resource: '*' }] }; },
        fixed: healthy,
        verify: /^aws iam simulate-principal-policy\b/, verifyText: 'invoice object par PutObject simulate karo',
        hints: [H1, 'PutObject ka EvalDecision explicitDeny hai — Allow hone par bhi. MatchedStatements mein Deny kis policy se aa raha? User ki inline policies dekho.',
          `aws iam delete-user-policy --user-name ${USER} --policy-name temp-freeze, phir simulate`],
        solution: ['cat runbook.md', simAllow1, listInline, `aws iam get-user-policy --user-name ${USER} --policy-name temp-freeze`, `aws iam delete-user-policy --user-name ${USER} --policy-name temp-freeze`, simAllow1],
        why: '<b>Explicit Deny</b> har Allow ko kaat deta hai. Incident ke waqt lagi "temp-freeze" policy hatana bhool gaye, toh CI ka PutObject ruk gaya. Temporary guardrail ki expiry aur owner likho.' },
      { id: 'admin-attached', title: 'CI user par AdministratorAccess jud gaya',
        break: a => { user(a).attachedPolicies.push('AdministratorAccess'); },
        fixed: healthy,
        verify: /^aws iam simulate-principal-policy\b/, verifyText: 'mana actions ka simulate dobara chalao',
        hints: [H1, 'Zaroori kaam theek, par archive ka GetObject aur iam:CreateUser bhi "allowed"! Kaunsi attached policy itna sab de rahi hai?',
          `aws iam detach-user-policy --user-name ${USER} --policy-arn arn:aws:iam::aws:policy/AdministratorAccess, phir mana actions ka simulate`],
        solution: ['cat runbook.md', simAllow1, simDenyIam, listAttached, `aws iam detach-user-policy --user-name ${USER} --policy-arn arn:aws:iam::aws:policy/AdministratorAccess`, simDenyIam],
        why: 'Kaam chal raha tha, isliye kisi ne dekha nahi — par <b>AdministratorAccess</b> se CI key leak se bahut saare resources badle ja sakte hain. Group ka explicit Deny ab bhi lagta hai. Mana-kaam wala probe yahi pakadta hai. Sirf zaroori, scoped policy rakho.' },
      { id: 'wildcard-resource', title: 'invoices-rw ka Resource shopkaro-invoices* ho gaya (archive bhi match)',
        break: a => { policy(a).document.Statement[0].Resource = `arn:aws:s3:::${BUCKET}*/*`; },
        fixed: healthy,
        verify: /^aws iam simulate-principal-policy\b/, verifyText: 'archive object par GetObject simulate karo',
        hints: [H1, 'Archive bucket ka GetObject "allowed", aur MatchedStatements mein invoices-rw hi hai. Uske Resource mein * kahan laga hai?',
          `${newVersion}, phir mana actions ka simulate`],
        solution: ['cat runbook.md', simAllow1, simDeny, getVersion, newVersion, simDeny],
        why: '<b>shopkaro-invoices*</b> mein * bucket ke naam par laga — shopkaro-invoices-archive bhi match. Resource ko exact bucket ARN tak baandho. Permissions tab badalti hain jab naya version default banta hai.' },
      { id: 'listbucket-arn', title: 'ListBucket ka Resource bucket ki jagah objects (/*) par chala gaya',
        break: a => { policy(a).document.Statement[1].Resource = `arn:aws:s3:::${BUCKET}/*`; },
        fixed: healthy,
        verify: /^aws iam simulate-principal-policy\b/, verifyText: 'ListBucket ka simulate dobara chalao',
        hints: [H1, 'GetObject/PutObject allowed, par ListBucket implicitDeny. s3:ListBucket kis ARN par lagta hai — bucket par ya objects par?',
          `${newVersion}, phir ListBucket ka simulate`],
        solution: ['cat runbook.md', simAllow1, simAllow2, getVersion, newVersion, simAllow2],
        why: '<b>s3:ListBucket</b> bucket ARN (arn:aws:s3:::shopkaro-invoices) par lagta hai, objects (/*) par nahi. Galat ARN = "policy likhi thi, phir bhi AccessDenied".' },
      { id: 'policy-detached', title: 'CI user se invoices-rw policy hat gayi',
        break: a => { user(a).attachedPolicies = []; },
        fixed: healthy,
        verify: /^aws iam simulate-principal-policy\b/, verifyText: 'invoice object par PutObject simulate karo',
        hints: [H1, 'Sab kuch implicitDeny — koi Deny match nahi, bas koi Allow hi nahi. User par kaunsi policy judi hai?',
          `aws iam attach-user-policy --user-name ${USER} --policy-arn ${POLICY_ARN}, phir simulate`],
        solution: ['cat runbook.md', simAllow1, listAttached, `aws iam attach-user-policy --user-name ${USER} --policy-arn ${POLICY_ARN}`, simAllow1],
        why: '<b>implicitDeny</b> = koi Allow match hi nahi hua (default deny); explicitDeny matlab kisi ne mana kiya. Yahan policy hi nahi judi thi. Admin jodna galat ilaaj — sirf scoped policy wapas jodo.' },
    ],
  });

  AG.addLab('iam', {
    type: 'chaos', id: 'chaos-iam', deck: 'iam', title: '🎲 Chaos round: CI permissions ka naya template',
    intro: 'Teen probe, ek galat permission. <b>EvalDecision</b> aur <b>MatchedStatements</b> padho, EK badlaav se theek karo.',
  });
})();
