# Pieces of the OddVoices recordings (Nathan Ho, CC0, gitlab.com/oddvoices/oddvoices, voices/), each
# fetched on its own: python3 oddvoices.py <air|cicada|quake> <that voice's labels.txt> <out> <labels...>
# The airy chops: air A u oU E '@' '{}' hA lA nA h{} l{} hu lu hoU loU noU doU hE nE jE h@ n@
import sys,os,wave,subprocess
from concurrent.futures import ThreadPoolExecutor
voice,labels,out,want=sys.argv[1],sys.argv[2],sys.argv[3],sys.argv[4:]
rate={'air':48000,'cicada':44100,'quake':48000}[voice]
os.makedirs(out,exist_ok=True); rows=[l.split() for l in open(labels) if l.strip()]
def get(r):
    a,b=int(float(r[0])*rate),int((float(r[1])+0.1)*rate); n=r[2].replace('{}','ae').replace('@`','er').replace('@','uh').replace(':','')
    d=subprocess.run(['curl','-sSL','-m','90','-f','-r',f'{44+2*a}-{44+2*b-1}',f'https://gitlab.com/oddvoices/oddvoices/-/raw/HEAD/voices/{voice}/audio.wav'],capture_output=True,check=True).stdout
    assert len(d)==2*(b-a),(r,len(d)); w=wave.open(f'{out}/{n}.wav','wb'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate); w.writeframes(d); w.close(); return n
got={}
for r in rows:
    if r[2] in want and r[2] not in got: got[r[2]]=r
print('missing',[w for w in want if w not in got])
with ThreadPoolExecutor(4) as ex: print(len(list(ex.map(get,got.values()))),'pieces')
