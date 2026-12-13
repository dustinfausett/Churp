export const zone = 'America/Denver';
export const periods = ['day', 'week', 'month', 'year'];
const dayMs = 86400000;
const clock = new Intl.DateTimeFormat('en-CA', {
  timeZone: zone, year:'numeric', month:'2-digit', day:'2-digit',
  hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23',
});

function wallTime(timestamp) {
  const p = Object.fromEntries(clock.formatToParts(timestamp).map(({type,value}) => [type,Number(value)]));
  return Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second) + timestamp % 1000;
}

function fromWallTime(value) {
  let timestamp = value;
  for (let i=0;i<3;i++) timestamp += value - wallTime(timestamp);
  return timestamp;
}

function start(value, period) {
  const d = new Date(value);
  if (period==='year') return Date.UTC(d.getUTCFullYear(),0,1);
  if (period==='month') return Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),1);
  const midnight = Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate());
  return period==='week' ? midnight - ((d.getUTCDay()+6)%7)*dayMs : midnight;
}

function move(value, period, count) {
  const d = new Date(value);
  if (period==='month') return Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+count,1);
  if (period==='year') return Date.UTC(d.getUTCFullYear()+count,0,1);
  return value + count * (period==='week'?7:1) * dayMs;
}

export function reportingWindow(now, period) {
  const local = wallTime(now), current = start(local,period), previous = move(current,period,-1);
  return {
    current:[fromWallTime(current),now+1],
    previous:[fromWallTime(previous),fromWallTime(Math.min(current,previous+local-current+1))],
  };
}

export function historyPeriods(now, period, limit) {
  const current = start(wallTime(now),period);
  return Array.from({length:limit},(_,index)=>{
    const day = move(current,period,index-limit+1);
    return {
      label: new Intl.DateTimeFormat('en-US',period==='year'?{year:'numeric',timeZone:'UTC'}:period==='month'?{month:'short',year:'2-digit',timeZone:'UTC'}:{month:'short',day:'numeric',timeZone:'UTC'}).format(day),
      range:[fromWallTime(day),Math.min(now+1,fromWallTime(move(day,period,1)))],
      complete:index<limit-1,
    };
  });
}

export function retentionWindow(signup, milestone) {
  const d = new Date(start(wallTime(signup),'day'));
  if(milestone===0) d.setUTCDate(d.getUTCDate()+30);
  else {
    const month=d.getUTCMonth()+(milestone===1?3:milestone===2?6:12), year=d.getUTCFullYear();
    const max=new Date(Date.UTC(year,month+1,0)).getUTCDate();
    d.setTime(Date.UTC(year,month,Math.min(max,d.getUTCDate())));
  }
  return [fromWallTime(+d),fromWallTime(+d+7*dayMs)];
}

export function reportingDay(now) {
  return new Date(start(wallTime(now),'day')).toISOString().slice(0,10);
}
