//! Actual paved street topology. A useful urban block is a bounded face
//! of the street-centre graph, not a preliminary parcel or a cut street.
use moderton_engine::{world::World,map::terrain};
use std::collections::{BTreeMap,BTreeSet,VecDeque};

#[derive(Default,Debug)]
struct Metrics {
    paved:usize, components:usize, cycles:usize, ends:usize, bends:usize,
    tees:usize, crosses:usize, parcel_rings:usize, parcels:usize,
    faces:usize, irregular:usize, standard:usize, smaller:usize, larger:usize, shapes:BTreeMap<(usize,usize,usize),usize>,
    buildings:usize, people:usize,
}

// The dual lattice has one square per adjacent four street-centre cells.
// Flood-fill through its sides except where a genuine street edge exists.
// This avoids counting a cut perimeter, diagonally touching road tiles, or
// tiny solid junctions as usable closed blocks. The exterior is unbounded.
fn street_faces(w:&World)->Vec<(usize,usize,usize)> {
    let n=w.map.n as usize;
    let side=n-1;
    let mut seen=vec![false;side*side];
    let road=|x:usize,z:usize|w.map.road[z*n+x];
    let mut faces=Vec::new();
    for first in 0..seen.len(){
        if seen[first]{continue;}
        seen[first]=true;
        let mut queue=VecDeque::from([first]);
        let (mut minx,mut minz,mut maxx,mut maxz)=(side,side,0,0);
        let(mut area,mut exterior)=(0,false);
        while let Some(i)=queue.pop_front(){
            let(x,z)=(i%side,i/side);
            minx=minx.min(x);maxx=maxx.max(x);minz=minz.min(z);maxz=maxz.max(z);
            area+=1;
            let barriers=[
                road(x,z)&&road(x+1,z),
                road(x+1,z)&&road(x+1,z+1),
                road(x,z+1)&&road(x+1,z+1),
                road(x,z)&&road(x,z+1),
            ];
            let neighbors=[
                z.checked_sub(1).map(|k|k*side+x),
                (x+1<side).then_some(i+1),
                (z+1<side).then_some(i+side),
                x.checked_sub(1).map(|_|i-1),
            ];
            for d in 0..4 {
                if barriers[d]{continue;}
                if let Some(j)=neighbors[d]{
                    if !seen[j]{seen[j]=true;queue.push_back(j);}
                }else{exterior=true;}
            }
        }
        // Real city blocks must have room for a building, not merely one
        // square metre of connected paving at a wide junction.
        if !exterior&&area>=9 {
            let(w,h)=(maxx-minx+1,maxz-minz+1);
            faces.push((w.min(h),w.max(h),area));
        }
    }
    faces
}

fn inspect(w:&World)->Metrics {
    let mut m=Metrics::default();
    let mut nets=BTreeSet::new();
    let mut degree_sum=0;
    for (i,&paved) in w.map.road.iter().enumerate(){
        if !paved{continue;}
        m.paved+=1;
        assert_ne!(w.roads.net[i],0,"paved road missing from graph");
        nets.insert(w.roads.net[i]);
        let mask=w.map.road_mask(i);
        let degree=mask.count_ones() as usize;
        degree_sum+=degree;
        match degree{1=>m.ends+=1,2 if mask!=5&&mask!=10=>m.bends+=1,3=>m.tees+=1,4=>m.crosses+=1,_=>{}}
    }
    m.components=nets.len();
    m.cycles=degree_sum/2 + m.components - m.paved;
    for face in street_faces(w){
        m.faces+=1;
        m.irregular+=(face.2!=face.0*face.1)as usize;
        m.standard+=(face==(8,8,64)) as usize;
        m.smaller+=(face.2<64) as usize;
        m.larger+=(face.2>64) as usize;
        *m.shapes.entry(face).or_default()+=1;
    }
    assert!(m.faces<=m.cycles,"bounded regions must be real graph cycles");
    for city in &w.cities {
        for &(bx,bz) in &city.blocks {
            m.parcels+=1;
            let x=city.cx+bx as i32*8;let z=city.cz+bz as i32*8;
            let road=|x,z|w.map.idx(x,z).is_some_and(|i|w.map.road[i]);
            if (0..=8).all(|a|road(x+a,z)&&road(x+a,z+8)&&road(x,z+a)&&road(x+8,z+a)){m.parcel_rings+=1;}
        }
        let mut net=None;
        for b in city.buildings.iter().map(|&i|&w.buildings[i as usize]).filter(|b|b.alive){
            m.buildings+=1;
            let i=b.access as usize;
            assert!(w.map.road[i],"initial building has no access cell");
            assert_ne!(w.roads.net[i],0);
            assert_eq!(*net.get_or_insert(w.roads.net[i]),w.roads.net[i],"isolated building access");
        }
    }
    m.people=w.people.iter().filter(|p|p.alive).count();
    m
}

#[test]
fn actual_fresh_ordinary_city_has_connected_varied_closed_blocks(){
    let mut all=Metrics::default();
    let mut per_seed=Vec::new();
    for seed in [7,13,31,42,83,119]{
        let mut w=World::new(128,seed);
        w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
        assert_eq!(w.populate(1,1,900),1);
        let m=inspect(&w);
        eprintln!("flat seed {seed}: {m:?}");
        assert!(m.people>=900);assert!(m.buildings>=30);
        assert_eq!(m.components,1,"every paved street connects, not just occupied entrances");
        per_seed.push((seed,m.faces,m.parcels,m.irregular,m.standard,m.ends,m.smaller,m.larger));
        all.paved+=m.paved;all.parcels+=m.parcels;
        all.faces+=m.faces;all.cycles+=m.cycles;all.ends+=m.ends;all.irregular+=m.irregular;all.standard+=m.standard;all.smaller+=m.smaller;all.larger+=m.larger;
        for (shape,count) in m.shapes{*all.shapes.entry(shape).or_default()+=count;}
    }
    eprintln!("flat aggregate: {all:?}");
    // A substantial network of closed blocks must survive. Adding dead-end
    // branches while deleting the square rings does not satisfy this gate.
    assert!(all.faces*4>=all.parcels*3,"retain a useful closed-block network, not cut roads");
    assert!(all.ends*2<=all.faces,"local cul-de-sacs must not dominate the road network");
    assert!(all.shapes.iter().filter(|(f,_)|f.0*f.1==f.2).count()>=4,"at least four rectangular size combinations across seeds");
    assert!(all.irregular*10>=all.faces,"real concave closed blocks should be visible across the generated cities");
    assert!(all.standard*2<=all.faces,"a majority of actual blocks should not repeat the preliminary square");
    assert!(all.larger>=2,"some true neighbourhoods larger than the preliminary cells");
    for (seed,faces,parcels,irregular,standard,ends,smaller,larger) in per_seed {
        assert!(faces*3>=parcels*2,"seed {seed}: too many closed neighbourhoods lost");
        assert!(irregular>=1,"seed {seed}: at least one genuinely irregular closed block");
        assert!(standard*2<=faces,"seed {seed}: repetitive 8x8 square pattern");
        assert!(ends<=faces,"seed {seed}: dangling streets dominate closed blocks");
        assert!(smaller>=2&&larger>=1,"seed {seed}: real smaller and larger enclosed blocks");
    }
    assert!(all.shapes.values().max().copied().unwrap_or(0)*5<=all.faces*3,"no one block shape should dominate");
}
#[test]
fn ready_made_populate_preserves_civilian_access_and_population(){
    for seed in [7,31,83]{
        let mut w=World::new(256,seed);
        let (countries,cities)=if seed==7{(3,2)}else{(2,3)};
        assert_eq!(w.populate(countries,cities,900),6);
        let m=inspect(&w);
        eprintln!("natural map {seed}: {m:?}");
        assert!(m.people>=5400);
        assert_eq!(m.components,1);
        assert!(m.faces*4>=m.parcels*3,"natural seed {seed}: too many closed blocks lost");
        assert!(m.ends*2<=m.faces,"natural seed {seed}: too many dangling streets");
        assert!(m.irregular*10>=m.faces&&m.standard*2<=m.faces,
            "natural seed {seed}: repeated square blocks must not dominate");
        assert!(m.smaller>=3&&m.larger>=1,"natural seed {seed}: need larger and smaller enclosed neighbourhoods");
        let saved=w.save();
        let mut loaded=World::load(&saved).unwrap();
        assert!(loaded.save()==saved,"new map must save/reload without changing roads");
        let first=w.buildings.iter().find(|b|b.alive).unwrap().access as usize;
        for b in loaded.buildings.iter().filter(|b|b.alive).take(100){
            assert!(loaded.roads.route(&loaded.map,first,b.access as usize).is_some());
        }
    }
}
