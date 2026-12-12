#!/bin/bash
B='https://gis.yavapaiaz.gov/ArcGIS/rest/services/ServicesPublicSafety911/E911_NENA_AP/MapServer'
echo "--- layers"; curl -s -m 20 "$B/layers?f=json" | python3 -c "import sys,json; d=json.load(sys.stdin); [print(l['id'], l['name'], [f['name'] for f in (l.get('fields') or [])][:40]) for l in d.get('layers',[])]"
for q in "6424 E COPPERFIELD" "7879 N MCWORTER" "8570 N RIVER RUN" "7710 N DOUBLE DOWN" "7501 E CIVIC"; do
  echo "--- $q"
  curl -s -m 20 -G "$B/find" --data-urlencode "searchText=$q" --data-urlencode "layers=0" -d "returnGeometry=true" -d "sr=4326" -d "f=json" | python3 -c "
import sys,json
d=json.load(sys.stdin)
r=d.get('results',[])
print(len(r),'results', d.get('error',''))
for x in r[:3]:
  a=x['attributes']; g=x.get('geometry',{})
  print('  ', x.get('foundFieldName'), '=', x.get('value'), '|', {k:v for k,v in a.items() if any(s in k.upper() for s in ('ADD','ST','ZIP','MSAG','CITY','POST','NUM','PLACE'))} , '@', g.get('y'), g.get('x'))
"
done
echo "--- CORS header check"
curl -s -m 20 -D - -o /dev/null -H "Origin: https://stupendous-kleicha-0e6276.netlify.app" "$B/find?searchText=7501%20E%20CIVIC&layers=0&f=json" | grep -i "access-control\|HTTP/"
