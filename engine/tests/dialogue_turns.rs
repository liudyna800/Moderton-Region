use moderton_engine::{export::{conversation_speaker,TALK_LINE_TICKS,View,HEADER},world::World,types::{State,Ride,Act}};

#[test]
fn one_speaker_at_a_time_and_turns_do_not_depend_on_camera(){
    for t in 0..TALK_LINE_TICKS*8 {
        assert_ne!(conversation_speaker(101,202,100,100+t),conversation_speaker(202,101,100,100+t));
        assert_eq!(conversation_speaker(101,202,100,100+t),t/TALK_LINE_TICKS%2==0);
    }
    let mut w=World::new(192,12);w.cfg.auto_war=false;w.populate(1,1,200);
    let at=(0..w.map.n*w.map.n).find(|&i|w.map.building[i]==0&&!w.map.road[i]&&!w.map.is_water(i)).unwrap();
    let (x,z)=w.map.center(at);
    let a=w.spawn(1,30.,true,1).unwrap();let b=w.spawn(1,29.,false,2).unwrap();
    for (i,px) in [(a,x-0.65),(b,x+0.65)]{
        let c=&mut w.people[i];c.x=px;c.z=z;c.state=State::Moving;c.ride=Ride::Foot;c.act=Act::Home;
    }
    let (ha,hb)=(w.ph(a),w.ph(b));assert!(w.greet(ha,hb,180));
    let pair=format!("[{},{}",ha.min(hb),ha.max(hb));
    assert!(w.describe(10,0).contains(&pair));
    assert!(w.describe(10,(at+1) as u32).contains(&pair));
    let (cx,cz)=w.map.xz(at);let far=w.map.idx((cx+50)%192,(cz+50)%192).unwrap();
    assert!(!w.describe(10,(far+1) as u32).contains(&pair));
    let view=View{x,z,dx:0.,dz:0.,near:100.,far:150.,follow:0,limit:10000};
    let mut out=vec![];w.snapshot(&view,&mut out);
    let flags=|id:u32,words:&Vec<u32>|->(u32,u32){
        let n=(words[4]+words[5]) as usize;
        let row=words[HEADER..HEADER+n*6].chunks_exact(6).find(|r|r[4]==id).unwrap();
        (row[5]>>8&15,row[5]>>29&1)
    };
    let sa=flags(ha,&out);let sb=flags(hb,&out);assert_eq!(sa.0,13);assert_eq!(sb.0,13);assert_ne!(sa.1,sb.1);
    w.tick+=TALK_LINE_TICKS;w.snapshot(&view,&mut out);assert_ne!(flags(ha,&out).1,sa.1);assert_ne!(flags(hb,&out).1,sb.1);
    w.part(a);w.snapshot(&view,&mut out);assert_ne!(flags(ha,&out).0,13);assert_ne!(flags(hb,&out).0,13);
}
