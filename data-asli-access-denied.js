AG.asliLabs.push({
  id: 'access-denied',
  icon: '🔐',
  title: 'AccessDenied',
  kindLabel: 'Asli Chaos · 2 round',
  minutes: 20,
  pitch: 'Lambda ko AccessDenied — error message padh kar sahi fix chuno: Allow ki kami ya explicit Deny?',
  level: 'iam',
  xp: 120,
  story: 'ShopKaro ka roz ka report function (shopkaro-report) orders table se ek order padhta hai, city wale index (by-city) se ' +
    'Pune ke orders ginta hai, aur reports table mein report likhta hai. Naye role ke saath pehli baar chala — aur fail.',
  steps: [
    {
      kind: 'setup',
      text: 'Orders table (index by-city ke saath), reports table, role shopkaro-report-role aur function banenge. Policy lab folder ' +
        'mein hai: report-policy.json.',
    },
    {
      kind: 'predict',
      text: 'cat report-policy.json — dynamodb:Query orders table par allowed hai. Function Query index (by-city) par karta hai. ' +
        'Function chalao: kya hoga?',
      options: ['Chal jaayega — Query allowed hai', 'Fail — index ka ARN table ke ARN se alag hai, policy use cover nahi karti',
        'Fail — Lambda ko DynamoDB ke liye VPC chahiye'],
      answer: 1,
      run: {
        cmd: 'aws lambda invoke --function-name $FN out.json',
        match: 'lambda invoke.*(\\$FN|shopkaro-report)',
        say: 'Function chalao, phir cat out.json se error padho:',
        expect: [{ want: ['functionError'], miss: 'FunctionError nahi aaya — kya policy pehle hi badal di? "↺ Lab shuru se" dabao.' }],
      },
      why: 'Index ka apna ARN hota hai: table/shopkaro-orders/index/by-city. Policy mein sirf table ka ARN tha, toh Query on index ' +
        'ke liye koi Allow nahi mila. cat out.json mein error saaf kehta hai: "because no identity-based policy allows" — matlab Allow ki kami.',
    },
    {
      kind: 'task',
      text: 'Policy theek karo: index par Query allow karo, par "*" mat lagao. "Check karo" function chalayega aur policy jaanchega.',
      action: 'fixQuery',
      hints: [
        'cat out.json — error mein "on resource:" ke baad kaunsa ARN likha hai?',
        'edit report-policy.json — ReadOrders ke Resource ko list banao: ["<table ARN>", "<table ARN>/index/by-city"]',
        'aws iam put-role-policy --role-name $ROLE --policy-name report-access --policy-document file://report-policy.json',
      ],
    },
    {
      kind: 'setup',
      reset: false,
      action: 'round2',
      text: 'Round 2 — agle hafte. Security team ek guardrail policy lagayegi: "report function kabhi orders delete na kare."',
      button: 'Agla hafta shuru karo',
    },
    {
      kind: 'predict',
      text: 'Report phir fail ho gaya. Teammate kehta hai: "report-access mein GetItem aur PutItem ka Allow toh hai hi — ek aur ' +
        'Allow jod do, chal jaayega." Function chalao aur error padho. Kya Allow jodne se chalega?',
      options: ['Haan — do Allow ho toh jeet jaata hai', 'Nahi — explicit Deny hamesha Allow se jeetta hai; Deny ko theek karna padega',
        'Haan, agar Allow wali policy guardrail se pehle bani ho'],
      answer: 1,
      run: {
        cmd: 'aws lambda invoke --function-name $FN out.json',
        match: 'lambda invoke.*(\\$FN|shopkaro-report)',
        expect: [{ want: ['functionError'], miss: 'FunctionError nahi aaya — kya guardrail pehle hi badal diya? "↺ Lab shuru se" dabao.' }],
      },
      why: 'IAM ka rule: explicit Deny > Allow > (kuch nahi = deny). Kitne bhi Allow jodo, ek matching Deny sab rok deta hai, aur ' +
        'policies ka order koi farak nahi daalta. cat out.json: "with an explicit deny in an identity-based policy". Guardrail ka ' +
        'Action "dynamodb:*Item" hai — yeh DeleteItem ke saath GetItem aur PutItem bhi pakad leta hai.',
    },
    {
      kind: 'task',
      text: 'Guardrail theek karo — hatao mat. Delete abhi bhi ruka rehna chahiye, bas report chale. "Check karo" function ko ' +
        'ek delete bhi try karwayega.',
      action: 'fixGuard',
      hints: [
        'cat guardrail.json — "dynamodb:*Item" kin-kin actions se match karta hai?',
        'edit guardrail.json — Action sirf "dynamodb:DeleteItem" karo.',
        'aws iam put-role-policy --role-name $ROLE --policy-name no-deletes --policy-document file://guardrail.json',
      ],
    },
    {
      kind: 'quiz',
      text: 'AccessDenied message ke aakhir mein "because no identity-based policy allows the dynamodb:Scan action" likha hai. ' +
        'Pehle kahan dekhoge?',
      options: ['Koi Deny dhoondho — kisi ne roka hai', 'Allow ki kami — kisi policy mein yeh action + resource jodna hai',
        'Key policy — DynamoDB mein bhi key policy hoti hai'],
      answer: 1,
      why: '"no ... policy allows" = kisi ne mana nahi kiya, bas kisi ne permission nahi di — Allow jodo. "with an explicit deny" = ' +
        'kisi Deny ne roka — wahi Deny dhoondho aur use chhota karo. Error message aadha kaam kar deta hai.',
    },
  ],
  takeaway: 'GSI (table ka doosra index, jaise by-city) ka ARN alag hota hai (table/…/index/…) — policy mein alag se do. ' +
    'Explicit Deny hamesha jeetta hai; Deny mein wildcard (jaise "*Item") socha-samjha rakho. AccessDenied message padho: ' +
    '"no policy allows" = Allow jodo, "explicit deny" = Deny dhoondho. Guardrail (upar se laga Deny) yahan doosra taala hai — ' +
    'role mein DeleteItem ka Allow tha hi nahi. Delete BatchWriteItem aur PartiQL se bhi hota hai, toh asli guardrail mein ' +
    'woh bhi rakho. Asli company mein guardrail aksar SCP hota hai; tab message mein "service control policy" likha aata hai.',
});
