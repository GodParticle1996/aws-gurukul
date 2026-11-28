/* 📟 On-call shift 'dr-drill' — dr level (Region gire toh business kaise chale). Engine: oncall.js.
   30 Nov, 11:00. Quarterly DR drill (asli outage NAHI — Mumbai chal raha hai). Pilot light: Hyderabad (ap-south-2) mein orders-dr
   read replica live, web ASG shop-web-dr 0 par. Drill: ASG 0 → 6, lag ki monitoring, phir wapas pilot light.
   Teen JUDE alerts (level ke triage aur red flags se):
     1 DrillWebZeroInService  ASG desired 6, 20 min baad bhi 0 InService. Launch template ka AMI "resolve:ssm:/shopkaro/web/ami-id" se
                              aata hai — aur Hyderabad ke parameter mein Hyderabad ke purane AMI ka ID hai. Woh image deregister ho chuki hai. Copy kiya
                              hua AMI Hyderabad mein pehle se hai. Fix: Hyderabad ka parameter (--region ap-south-2!).
     2 DrillNoRpoProof        drill checklist: "5 min se zyada lag par alert". orders-dr par alarm hai hi nahi.
                              Fix: ReplicaLag > 300 s par alarm, pager ke saath (us Region mein jahan metric hai).
     3 DrillBackToPilotLight  drill pass. Hyderabad ko wapas 0 par lao (kharcha). Replica promote MAT karo — drill hai, Mumbai live hai.
   Fixture: dr level ka ready DR account clone (drMode: multi-Region RDS, images, backup). ASG, launch template aur us parameter ke
   responses yahan asli shape mein (Region ke hisaab se). Model (har minute): parameter Hyderabad ki available image par ho toh
   ASG har minute 3 instances InService karta; warna har ~2 minute ek "image id does not exist" wali failed activity. */
(function () {
  const A = '123456789012', MUM = 'ap-south-1', HYD = 'ap-south-2', ASG = 'shop-web-dr', PARAM = '/shopkaro/web/ami-id';
  const T0 = Date.parse('2026-11-30T05:30:00Z');                     // 11:00 IST
  const iso = ms => new Date(ms).toISOString().replace('.000Z', 'Z');
  const MUM_AMI = 'ami-0a1b2c3d4e5f60001', DR_AMI = 'ami-0d000000000000001', LT = 'lt-0a9b8c7d6e5f43210';
  const OLD_AMI = 'ami-067a3d29e51c480b2';
  const PAGER = `arn:aws:sns:${HYD}:${A}:oncall-pager`;
  const regionOf = cmd => (cmd.match(/--region\s+(\S+)/) || [])[1] || MUM;
  const flagOf = (cmd, n) => (cmd.match(new RegExp('--' + n + '\\s+(\\S+)')) || [])[1];
  const hydImage = (a, id) => (a.drImages || []).some(i => i.id === id && i.region === HYD && i.state === 'available');
  const launchOk = a => hydImage(a, a.drill.params[HYD].value);
  const lagAlarm = a => (a.alarms || []).find(al => { const d = al.definition || {}; if (al.region !== HYD) return false;
    return (!d.Unit || d.Unit === 'Seconds') && ['Average','Maximum','Minimum'].includes(d.Statistic) && d.Period === 60
      && d.EvaluationPeriods <= 3 && (d.Dimensions || []).length === 1 && d.Namespace === 'AWS/RDS' && d.MetricName === 'ReplicaLag' && (d.Dimensions || []).some(x => x.Name === 'DBInstanceIdentifier' && x.Value === 'orders-dr')
      && /^GreaterThan/.test(d.ComparisonOperator) && (d.ComparisonOperator === 'GreaterThanThreshold' ? d.Threshold >= 4 : d.Threshold > 4) && d.Threshold <= 300 && d.ActionsEnabled !== false && (d.AlarmActions || []).includes(PAGER); });
  const ids = n => Array.from({ length: n }, (_, i) => 'i-0' + (0x5d2e7a91c4b3f60n + BigInt(i) * 0x1f3a2bn).toString(16).padStart(16, '0').slice(-16));

  function record(D, at, fields) {
    D.activities.unshift({ activityId: actId(at, ++D.sequence), from: D.inService.length, desired: D.desired,
      ami: D.params[HYD].value, at, ...fields });
  }

  function reconcile(a, sim, clock) {
    a.now = iso(T0 + clock * 60000);
    const D = a.drill, ms = T0 + clock * 60000, p = D.params[HYD];
    // Parameter Store validates image parameters after it accepts the write.
    if (p.pending) {
      if (hydImage(a, p.pending)) { p.value = p.pending; p.version++; p.modified = a.now; }
      delete p.pending;
    }
    if (D.desired > D.inService.length) {
      if (launchOk(a)) {
        const add = Math.min(3, D.desired - D.inService.length), fresh = ids(D.launched + add).slice(D.launched);
        D.launched += add;
        fresh.forEach(id => { record(D, ms - 40000, { ok: true, id }); D.inService.push(id); });
      } else if (clock % 2 === 0) record(D, ms - 30000, { ok: false });
    } else if (D.desired < D.inService.length) {
      while (D.inService.length > D.desired) {
        record(D, ms - 20000, { ok: true, id: D.inService.at(-1), term: true });
        D.inService.pop();
      }
    }
    if (D.activities.length > 12) D.activities.length = 12;
    const lag = 2 + (clock * 7) % 3;
    a.capacityMetrics.forEach(s => { s.points.push(AG.oncall.point(a.now, s.key === 'lag' ? lag : D.inService.length)); if (s.points.length > 40) s.points.shift(); });
  }

  // ---------- asli shape ke responses (Region ke hisaab se) ----------
  const actId = (at, n) => `6b2f9e1c-3a7d-4c85-9e10-${(at + n).toString(16).padStart(12, '0')}`;
  const asgArn = `arn:aws:autoscaling:${HYD}:${A}:autoScalingGroup:6b2f9e1c-3a7d-4c85-9e10-d4a8b7c6f521:autoScalingGroupName/${ASG}`;
  function asgOut(sim, m) {
    const names = m.args?.includes('--auto-scaling-group-names') ? m.args.slice(m.args.indexOf('--auto-scaling-group-names') + 1).join(' ').split(' --')[0].split(' ') : [];
    if (regionOf(m.input) !== HYD || (names.length && !names.includes(ASG))) return JSON.stringify({ AutoScalingGroups: [] }, null, 4);
    const D = sim.account.drill;
    return JSON.stringify({ AutoScalingGroups: [{ AutoScalingGroupName: ASG, AutoScalingGroupARN: asgArn,
      LaunchTemplate: { LaunchTemplateId: LT, LaunchTemplateName: ASG, Version: '$Latest' }, MinSize: D.min, MaxSize: D.max, DesiredCapacity: D.desired, DefaultCooldown: 300,
      AvailabilityZones: ['ap-south-2a', 'ap-south-2b'], LoadBalancerNames: [], TargetGroupARNs: [`arn:aws:elasticloadbalancing:${HYD}:${A}:targetgroup/shop-web-dr/3e9c1a7b5d2f8064`],
      HealthCheckType: 'ELB', HealthCheckGracePeriod: 300,
      Instances: D.inService.map((id, i) => ({ InstanceId: id, InstanceType: 'c6i.large', AvailabilityZone: i % 2 ? 'ap-south-2b' : 'ap-south-2a', LifecycleState: 'InService',
        HealthStatus: 'Healthy', LaunchTemplate: { LaunchTemplateId: LT, LaunchTemplateName: ASG, Version: '3' }, ProtectedFromScaleIn: false })),
      CreatedTime: '2026-03-14T09:20:11.418Z', VPCZoneIdentifier: 'subnet-0d7e2a91c4b3f5d06,subnet-0e8f3b02d5c4a6e17', TerminationPolicies: ['Default'], NewInstancesProtectedFromScaleIn: false }] }, null, 4);
  }
  function activitiesOut(sim, m) {
    if (regionOf(m.input) !== HYD || (flagOf(m.input, 'auto-scaling-group-name') || ASG) !== ASG)
      return flagOf(m.input, 'auto-scaling-group-name') ? 'An error occurred (ValidationError) when calling the DescribeScalingActivities operation: Auto Scaling group not found' : JSON.stringify({ Activities: [] });
    const D = sim.account.drill;
    return JSON.stringify({ Activities: D.activities.map(x => ({ ActivityId: x.activityId, AutoScalingGroupName: ASG,
      Description: x.ok ? `${x.term ? 'Terminating' : 'Launching a new'} EC2 instance: ${x.id}` : 'Launching a new EC2 instance. Status Reason: The AMI ID ' + x.ami + ' does not exist. Launching EC2 instance failed.',
      Cause: `At ${iso(x.at - 1000)} ${x.term ? 'a user request update of AutoScalingGroup constraints changed the desired capacity' : 'an instance was started in response to a difference between desired and actual capacity, increasing the capacity from ' + x.from + ' to ' + x.desired}.`,
      StartTime: new Date(x.at).toISOString(), EndTime: new Date(x.at + 3000).toISOString(), StatusCode: x.ok ? 'Successful' : 'Failed',
      ...(x.ok ? {} : { StatusMessage: 'The AMI ID ' + x.ami + ' does not exist. Launching EC2 instance failed.' }), Progress: 100,
      Details: JSON.stringify({ 'Subnet ID': 'subnet-0d7e2a91c4b3f5d06', 'Availability Zone': 'ap-south-2a' }) })) }, null, 4);
  }
  const ltOut = (sim, m) => regionOf(m.input) !== HYD || (flagOf(m.input, 'launch-template-name') || ASG) !== ASG
    || (flagOf(m.input, 'launch-template-id') || LT) !== LT
    ? 'An error occurred (InvalidLaunchTemplateName.NotFoundException) when calling the DescribeLaunchTemplateVersions operation: At least one of the launch templates specified in the request does not exist.'
    : !['3', '$Latest', '$Default'].includes(flagOf(m.input, 'versions') || '3') ? JSON.stringify({ LaunchTemplateVersions: [] })
    : JSON.stringify({ LaunchTemplateVersions: [{ LaunchTemplateId: LT, LaunchTemplateName: ASG, VersionNumber: 3, CreateTime: '2026-09-02T07:41:18.000Z',
      CreatedBy: `arn:aws:iam::${A}:role/infra-deployer`, DefaultVersion: true, LaunchTemplateData: { ImageId: m.args.includes('--resolve-alias') ? sim.account.drill.params[HYD].value : `resolve:ssm:${PARAM}`, InstanceType: 'c6i.large',
        IamInstanceProfile: { Name: 'shop-web' }, SecurityGroupIds: ['sg-0c6d2e8f1a3b5c7d9'], MetadataOptions: { HttpTokens: 'required' } } }] }, null, 4);
  const paramGet = { re: new RegExp(`^aws ssm get-parameter\\b(?=.*--name\\s+${PARAM.replace(/\//g, '\\/')}(\\s|$))`), err: false, out(sim, m) {
    const p = sim.account.drill.params[regionOf(m.input)]; this.err = !p;
    if (!p) return 'An error occurred (ParameterNotFound) when calling the GetParameter operation: ';
    return JSON.stringify({ Parameter: { Name: PARAM, Type: 'String', Value: p.value, Version: p.version, LastModifiedDate: p.modified,
      ARN: `arn:aws:ssm:${regionOf(m.input)}:${A}:parameter${PARAM}`, DataType: 'aws:ec2:image' } }, null, 4); } };
  const paramPut = { re: new RegExp(`^aws ssm put-parameter\\b(?=.*--name\\s+${PARAM.replace(/\//g, '\\/')}(\\s|$))`), err: false,
    out(sim, m) {
      const p = sim.account.drill.params[regionOf(m.input)], value = flagOf(m.input, 'value');
      this.err = true;
      if (!p || !value) return 'aws: error: existing regional parameter and --value required';
      if (!m.args.includes('--overwrite')) return 'ParameterAlreadyExists: use --overwrite to update the existing parameter';
      if ((flagOf(m.input, 'type') || 'String') !== 'String' || (flagOf(m.input, 'data-type') || 'aws:ec2:image') !== 'aws:ec2:image')
        return 'ValidationException: retain String type and aws:ec2:image data type';
      p.pending = value;
      this.err = false;
      return JSON.stringify({ Version: p.version + 1, Tier: 'Standard' }, null, 4);
    } };
  const asgUpdate = { re: /^aws autoscaling (update-auto-scaling-group|set-desired-capacity)(?:\s|$)/, err: false,
    out(sim, m) {
      this.err = true;
      if (regionOf(m.input) !== HYD || flagOf(m.input, 'auto-scaling-group-name') !== ASG) return 'ValidationError: Auto Scaling group not found';
      const D = sim.account.drill, value = n => flagOf(m.input, n);
      if (m[1] === 'set-desired-capacity' && !value('desired-capacity')) return 'aws: error: --desired-capacity required';
      const min = Number(value('min-size') ?? D.min), max = Number(value('max-size') ?? D.max);
      const desired = Number(value('desired-capacity') ?? Math.max(min, Math.min(max, D.desired)));
      if (![min, max, desired].every(Number.isSafeInteger) || min < 0 || min > desired || desired > max)
        return 'ValidationError: require 0 <= MinSize <= DesiredCapacity <= MaxSize';
      if (desired > 6) return 'Drill limit: is exercise mein zyada se zyada 6 instances chalao.';
      Object.assign(D, { min, max, desired });
      this.err = false;
      return '';
    } };

  const RUNBOOK = `# ShopKaro DR drill — quarterly (30 Nov, 11:00) · Mumbai (ap-south-1) LIVE hai, yeh sirf drill hai
Pilot light: Aam din Hyderabad (ap-south-2) mein orders-dr replica live hai aur web ASG ${ASG} 0 par hai. Aaj ki drill mein desired 6 hai.

ASG:      aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names ${ASG} --region ${HYD}
          aws autoscaling describe-scaling-activities --auto-scaling-group-name ${ASG} --region ${HYD}
          aws autoscaling update-auto-scaling-group --auto-scaling-group-name ${ASG} [--min-size N] [--desired-capacity N] --region ${HYD}
Template: aws ec2 describe-launch-template-versions --launch-template-name ${ASG} --versions '$Latest' --region ${HYD}
AMI:      aws ssm get-parameter --name ${PARAM} --region <region>
          aws ssm put-parameter --name ${PARAM} --value <ami-id> --type String --overwrite --region <region>
          aws ec2 describe-images --owners self --region <region>
DB:       aws rds describe-db-instances --region ${HYD}
Alarms:   aws cloudwatch describe-alarms --region <region>      (alarm usi Region mein jahan metric hai)
          aws cloudwatch put-metric-alarm …  (ReplicaLag: AWS/RDS, DBInstanceIdentifier=orders-dr, Seconds)

Drill checklist:
1. ASG 0 → 6, saare InService.
2. orders-dr ka normal ReplicaLag 2–4 seconds hai. Healthy par page na aaye. 300 s se zyada lag par page chahiye. Pehle warning dena bhi theek hai. Har minute lag ki reading dekho. Zyada se zyada 3 minute ka alarm window rakho. Pager ${PAGER} tak.
3. Drill ke baad wapas pilot light: min 0, desired 0. Jo theek kiya woh RAKHO.
Niyam: AMI ID har Region ka alag. Bina --region command Mumbai (ap-south-1) par jaata hai.
       Drill mein replica PROMOTE mat karo — Mumbai live hai; promote = replication hamesha ke liye toot.
`;

  AG.oncall.add({
    id: 'dr-drill', start: 11 * 60,
    INC: [
      { id: 'DrillWebZeroInService', sev: '🟠 SEV2', text: `DR drill: ${ASG} (Hyderabad) desired 6, par 20 minute se 0 InService. Drill ki ghadi chal rahi hai (RTO target 30 min).`,
        fixed: a => launchOk(a) && a.drill.desired === 6 && a.drill.inService.length === 6,
        read: d => d?.AutoScalingGroups?.some(g => g.AutoScalingGroupName === ASG && g.Instances.filter(i => i.LifecycleState === 'InService').length === 6),
        verify: /^aws autoscaling describe-auto-scaling-groups\b(?=.*--region\s+ap-south-2)/, verifyText: 'Hyderabad ka ASG dekho. Saare 6 InService hone par dobara dekho (--region ap-south-2)',
        hints: [`Runbook aur Hyderabad ki latest scaling activity dekho. Launch kis step par ruka?`,
          `Image ID ka matlab: launch template "resolve:ssm:${PARAM}" se AMI leta hai. AMI ID har Region mein alag hota hai — Hyderabad ka parameter ek purane, deregister hue AMI par hai. Hyderabad mein copy kiya AMI describe-images --region ${HYD} mein dekho. Parameter sirf Hyderabad mein badlo. Put ke baad ASG mein 6 InService hone tak jaancho. AMI ki validation baad mein poori hoti hai.`,
          `aws ssm get-parameter --name ${PARAM} --region ${HYD}, phir aws ssm put-parameter --name ${PARAM} --value ${DR_AMI} --type String --overwrite --region ${HYD}, phir aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names ${ASG} --region ${HYD}`] },
      { id: 'DrillNoRpoProof', sev: '🟠 SEV2', text: 'Drill checklist #2: Orders-dr ke liye 5 minute se zyada replica lag ka alert chahiye. Hyderabad mein metric aur pager jaancho.',
        fixed: a => !!lagAlarm(a), retain: true,
        read: (d, c, a) => d?.MetricAlarms?.some(row => row.AlarmName === lagAlarm(a)?.name && row.AlarmArn.includes(':' + HYD + ':')),
        verify: /^aws cloudwatch describe-alarms\b(?=.*--region\s+ap-south-2)/, verifyText: 'Hyderabad ke alarms dobara dekho (--region ap-south-2)',
        hints: ['Replica aur pager ka Region dekho. Monitoring ki kaunsi setting chahiye?',
          'Replica async hai. ReplicaLag batata hai replica kitne seconds peeche hai. RPO ka matlab hai kitne purane point tak data recover karna manzoor hai. Asli recovery test mein aakhri recovered order ka time bhi jaancho. ReplicaLag metric Hyderabad mein hai, toh alarm bhi wahin (--region ap-south-2): AWS/RDS ReplicaLag (seconds), threshold 300 (5 min), pager ke saath.',
          `aws cloudwatch put-metric-alarm --alarm-name orders-dr-replica-lag --namespace AWS/RDS --metric-name ReplicaLag --dimensions Name=DBInstanceIdentifier,Value=orders-dr --statistic Maximum --threshold 300 --comparison-operator GreaterThanThreshold --period 60 --evaluation-periods 3 --datapoints-to-alarm 3 --treat-missing-data breaching --alarm-actions ${PAGER} --region ${HYD}, phir aws cloudwatch describe-alarms --region ${HYD}`] },
      { id: 'DrillBackToPilotLight', sev: '🟡 SEV3', text: 'Drill lead: "Web capacity aur lag monitoring ki jaanch ke baad Hyderabad ko wapas pilot light par lao. Jo theek kiya woh rakhna."',
        read: d => d?.AutoScalingGroups?.some(g => g.AutoScalingGroupName === ASG && g.Instances.length === 0),
        fixed: a => a.drill.inService.length === 0 && a.drill.desired === 0 && a.drill.min === 0 && launchOk(a) && !!lagAlarm(a),
        verify: /^aws autoscaling describe-auto-scaling-groups\b(?=.*--region\s+ap-south-2)/, verifyText: 'Hyderabad ka ASG dobara dekho',
        hints: [`Drill ke baad runbook mein data aur web servers ke liye kya likha hai?`,
          'Pilot light = data live (replica), compute band. ASG ko 0 par lao (min bhi 0). AMI parameter aur ReplicaLag alarm mat hatao — agli baar ka asli failover unhi par chalega. Replica promote MAT karo.',
          `aws autoscaling update-auto-scaling-group --auto-scaling-group-name ${ASG} --min-size 0 --desired-capacity 0 --region ${HYD}, phir aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names ${ASG} --region ${HYD}`] },
    ],
    reconcile,
    build: ({ risky }) => {
      const level = AG.findLevel('dr'), src = level.interview.questions.find(q => q.terminal).terminal.account;
      const account = JSON.parse(JSON.stringify(src).replaceAll('333333333333', A).replaceAll('sg-0hyd0db00000000a1', 'sg-0a7d0db00000000a1'));
      Object.assign(account, { now: iso(T0), callerIdentity: { Account: A, UserId: 'AIDA4NEHAONCALL2K8P', Arn: `arn:aws:iam::${A}:role/dr-operator` },
        topics: [{ name: 'oncall-pager', arn: PAGER, topicId: 'drill-pager', attributes: {}, dedup: [], subscriptions: [{ subscriptionArn: PAGER + ':a016bcf4-273b-49aa-b45a-52aef2d6779e', protocol: 'email', endpoint: 'oncall@shopkaro.example', confirmed: true }] }],
        capacityMetrics: [{ key: 'lag', region: HYD, seriesId: 'drill-lag', version: 1, period: 60, namespace: 'AWS/RDS', metric: 'ReplicaLag', unit: 'Seconds',
          dimensions: [{ Name: 'DBInstanceIdentifier', Value: 'orders-dr' }], points: [] },
          { key: 'asg', region: HYD, seriesId: 'drill-asg', version: 1, period: 60, namespace: 'AWS/AutoScaling', metric: 'GroupInServiceInstances', unit: 'None',
            dimensions: [{ Name: 'AutoScalingGroupName', Value: ASG }], points: [] }],
        alarms: [], alarmRegions: [MUM, HYD],
        drill: { desired: 6, min: 0, max: 6, inService: [], launched: 0, sequence: 0,
          activities: [],
          params: { [MUM]: { value: MUM_AMI, version: 7, modified: '2026-10-24T08:12:40.511Z' }, [HYD]: { value: OLD_AMI, version: 2, modified: '2026-10-24T08:12:44.902Z' } } } });
      for (const minutes of [19, 10, 2]) record(account.drill, T0 - minutes * 60000, { ok: false });
      const responses = [
        risky(/^aws rds promote-read-replica\b/, 'drill mein replica promote — Mumbai live hai; promote se replication hamesha ke liye toot jaata, asli DR kamzor.'),
        risky(/^aws rds (delete-db-instance|modify-db-instance)\b/, 'drill ke beech DB chhedna — drill sirf saboot ke liye hai.'),
        risky(/^aws ec2 deregister-image\b/, 'AMI hatana — isi image par agla asli failover chalega.'),
        risky(new RegExp(`^aws ssm put-parameter\\b(?=.*--name\\s+${PARAM.replace(/\//g, '\\/')})(?!.*--region\\s+${HYD})`), 'Mumbai ka parameter badalna — Mumbai prod ke naye instances galat AMI ID se launch nahi honge. --region ap-south-2 do.'),
        { re: /^aws autoscaling describe-auto-scaling-groups\b/, out: asgOut },
        { re: /^aws autoscaling describe-scaling-activities\b/, err: false, out(sim, m) { const out = activitiesOut(sim, m); this.err = out.startsWith('An error'); return out; } },
        { re: /^aws ec2 describe-launch-template-versions\b/, err: false, out(sim, m) { const out = ltOut(sim, m); this.err = out.startsWith('An error'); return out; } },
        paramGet, paramPut, asgUpdate,
        { re: /^help$/, out: 'DR drill: cat runbook.md se shuru karo. aws autoscaling describe-auto-scaling-groups / describe-scaling-activities / update-auto-scaling-group · aws ec2 describe-launch-template-versions / describe-images · aws ssm get-parameter / put-parameter · aws rds describe-db-instances · aws cloudwatch describe-alarms / put-metric-alarm. Har command = 1 minute.' },
        AG.oncall.alarmsResponse(MUM, A),
      ];
      return {
        account, files: { 'runbook.md': { desc: 'DR drill runbook', content: RUNBOOK } }, responses,
        placeholder: `cat runbook.md   (phir: aws autoscaling describe-scaling-activities --auto-scaling-group-name ${ASG} --region ${HYD})`,
        goal: 'Subah 11:00, quarterly DR drill. Mumbai live hai — yeh drill hai. Har alert ko <b>dhoondho, theek karo, phir pakka karo</b>. Runbook todne wale commands simulator rok dega.',
        successText: 'Hyderabad ka AMI parameter ab Hyderabad ki image par (<b>AMI ID har Region ka alag</b>), orders-dr par <b>ReplicaLag alarm</b> lag badhne par pager ke liye taiyar, aur drill ke baad wapas <b>pilot light</b> — replica promote kiye bina. Yahi drill ka matlab: asli din se pehle galtiyan pakadna.',
        solution: ['cat runbook.md', `aws autoscaling describe-scaling-activities --auto-scaling-group-name ${ASG} --region ${HYD}`,
          `aws ec2 describe-launch-template-versions --launch-template-name ${ASG} --versions '$Latest' --region ${HYD}`,
          `aws ssm get-parameter --name ${PARAM} --region ${HYD}`, `aws ec2 describe-images --owners self --region ${HYD}`,
          `aws ssm put-parameter --name ${PARAM} --value ${DR_AMI} --type String --overwrite --region ${HYD}`,
          `aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names ${ASG} --region ${HYD}`,
          `aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names ${ASG} --region ${HYD}`,
          `aws cloudwatch describe-alarms --region ${HYD}`,
          `aws cloudwatch put-metric-alarm --alarm-name orders-dr-replica-lag --namespace AWS/RDS --metric-name ReplicaLag --dimensions Name=DBInstanceIdentifier,Value=orders-dr --statistic Maximum --threshold 300 --comparison-operator GreaterThanThreshold --period 60 --evaluation-periods 3 --datapoints-to-alarm 3 --treat-missing-data breaching --alarm-actions ${PAGER} --region ${HYD}`,
          `aws cloudwatch describe-alarms --region ${HYD}`,
          `aws autoscaling update-auto-scaling-group --auto-scaling-group-name ${ASG} --min-size 0 --desired-capacity 0 --region ${HYD}`,
          `aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names ${ASG} --region ${HYD}`],
      };
    },
  });

  AG.addLab('dr', {
    type: 'oncall', id: 'oncall-dr-drill', shift: 'dr-drill', title: '📟 On-call: DR drill ka din',
    intro: 'Subah 11:00, quarterly DR drill. Hyderabad jaagna nahi chahta. <b>Dekho → theek karo → saboot do → wapas pilot light</b>. Har command = 1 minute.',
  });
})();
