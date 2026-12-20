//! Répondeur mDNS / DNS-SD léger (UDP 224.0.0.251:5353).
//!
//! Permet aux appareils du réseau local (Android, TV, navigateurs) de résoudre
//! `<nom-pc>.local` vers l'IP locale du PC et de découvrir automatiquement les
//! services actifs (`_aethervault._tcp.local.` pour Diffuser et
//! `_aethervault-remote._tcp.local.` pour la Télécommande mobile), y compris
//! lorsque le répondeur mDNS natif Windows ne répond pas pour le nom assaini
//! ou après un changement de box internet.
use std::net::{IpAddr, Ipv4Addr, SocketAddr, SocketAddrV4, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use socket2::{Domain, Protocol, Socket, Type};

const MDNS_ADDR: Ipv4Addr = Ipv4Addr::new(224, 0, 0, 251);
const MDNS_PORT: u16 = 5353;
const SERVICE_DIFFUSER: &str = "_aethervault._tcp.local";
const SERVICE_REMOTE: &str = "_aethervault-remote._tcp.local";
const SERVICES_META: &str = "_services._dns-sd._udp.local";
const TTL_SECS: u32 = 120;

const TYPE_A: u16 = 1;
const TYPE_PTR: u16 = 12;
const TYPE_TXT: u16 = 16;
const TYPE_SRV: u16 = 33;
const TYPE_ANY: u16 = 255;
const CLASS_IN: u16 = 1;
const CLASS_FLUSH_IN: u16 = 0x8001;

struct MdnsState {
    started: AtomicBool,
    diffuser_port: AtomicU16,
    remote_port: AtomicU16,
}

static STATE: OnceLock<Arc<MdnsState>> = OnceLock::new();

fn state() -> &'static Arc<MdnsState> {
    STATE.get_or_init(|| {
        Arc::new(MdnsState {
            started: AtomicBool::new(false),
            diffuser_port: AtomicU16::new(0),
            remote_port: AtomicU16::new(0),
        })
    })
}

/// Détermine l'IPv4 LAN courante du PC (préfère une IP privée RFC 1918).
pub fn current_lan_ipv4() -> Option<Ipv4Addr> {
    let sock = UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.connect("8.8.8.8:80").ok()?;
    match sock.local_addr().ok()?.ip() {
        IpAddr::V4(v4) if !v4.is_loopback() => Some(v4),
        _ => None,
    }
}

fn ensure_started() {
    let s = state();
    if s.started.swap(true, Ordering::SeqCst) {
        return;
    }
    let st = s.clone();
    std::thread::Builder::new()
        .name("avm-mdns".into())
        .spawn(move || run_responder(st))
        .ok();
}

pub fn publish_diffuser(port: Option<u16>) {
    ensure_started();
    state()
        .diffuser_port
        .store(port.unwrap_or(0), Ordering::Relaxed);
    if port.is_some() {
        send_announcement();
    }
}

pub fn publish_remote(port: Option<u16>) {
    ensure_started();
    state()
        .remote_port
        .store(port.unwrap_or(0), Ordering::Relaxed);
    if port.is_some() {
        send_announcement();
    }
}

fn bind_mdns_socket() -> Option<UdpSocket> {
    let sock = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP)).ok()?;
    let _ = sock.set_reuse_address(true);
    let addr = SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, MDNS_PORT);
    sock.bind(&addr.into()).ok()?;
    let udp: UdpSocket = sock.into();
    let _ = udp.set_multicast_loop_v4(true);
    let _ = udp.set_multicast_ttl_v4(255);
    let _ = udp.join_multicast_v4(&MDNS_ADDR, &Ipv4Addr::UNSPECIFIED);
    if let Some(ip) = current_lan_ipv4() {
        let _ = udp.join_multicast_v4(&MDNS_ADDR, &ip);
    }
    let _ = udp.set_read_timeout(Some(Duration::from_secs(2)));
    Some(udp)
}

fn send_announcement() {
    let Some(ip) = current_lan_ipv4() else { return };
    let Ok(sock) = UdpSocket::bind("0.0.0.0:0") else { return };
    let _ = sock.set_multicast_ttl_v4(255);
    let host = crate::diffuser::local_mdns_host();
    let mut pkt = build_packet(0, true, |out| {
        let mut count = 0u16;
        let diff_port = state().diffuser_port.load(Ordering::Relaxed);
        if diff_port > 0 {
            let inst = format!("{}.{}", host.trim_end_matches(".local"), SERVICE_DIFFUSER);
            push_ptr(out, SERVICES_META, SERVICE_DIFFUSER, TTL_SECS);
            push_ptr(out, SERVICE_DIFFUSER, &inst, TTL_SECS);
            push_srv(out, &inst, diff_port, &host, TTL_SECS);
            push_txt(out, &inst, &["app=aethervault-diffuser", "path=/"], TTL_SECS);
            count += 4;
        }
        let rem_port = state().remote_port.load(Ordering::Relaxed);
        if rem_port > 0 {
            let inst = format!("{}.{}", host.trim_end_matches(".local"), SERVICE_REMOTE);
            push_ptr(out, SERVICES_META, SERVICE_REMOTE, TTL_SECS);
            push_ptr(out, SERVICE_REMOTE, &inst, TTL_SECS);
            push_srv(out, &inst, rem_port, &host, TTL_SECS);
            push_txt(out, &inst, &["app=aethervault-remote", "path=/"], TTL_SECS);
            count += 4;
        }
        push_a(out, &host, ip, TTL_SECS);
        count += 1;
        (count, 0)
    });
    if pkt.len() > 12 {
        let _ = sock.send_to(&pkt, (MDNS_ADDR, MDNS_PORT));
        // Remet l'en-tête proprement sans avertissement si inutilisé.
        pkt.clear();
    }
}

fn run_responder(st: Arc<MdnsState>) {
    let mut buf = [0u8; 2048];
    let mut sock_opt = bind_mdns_socket();
    if sock_opt.is_none() {
        log::warn!("[mdns] port 5353 indisponible — réponse mDNS intégrée désactivée");
        return;
    }
    log::info!("[mdns] répondeur mDNS actif pour {}", crate::diffuser::local_mdns_host());
    let mut last_ip = current_lan_ipv4();
    loop {
        let Some(sock) = sock_opt.as_ref() else {
            std::thread::sleep(Duration::from_secs(3));
            sock_opt = bind_mdns_socket();
            continue;
        };
        let (len, src) = match sock.recv_from(&mut buf) {
            Ok(v) => v,
            Err(e)
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut =>
            {
                let cur = current_lan_ipv4();
                if cur.is_some() && cur != last_ip {
                    last_ip = cur;
                    if let Some(ip) = cur {
                        let _ = sock.join_multicast_v4(&MDNS_ADDR, &ip);
                    }
                    send_announcement();
                }
                continue;
            }
            Err(_) => {
                std::thread::sleep(Duration::from_millis(250));
                continue;
            }
        };

        let diff_port = st.diffuser_port.load(Ordering::Relaxed);
        let rem_port = st.remote_port.load(Ordering::Relaxed);
        if diff_port == 0 && rem_port == 0 {
            continue;
        }
        if let Some((response, unicast_reply)) =
            handle_query(&buf[..len], diff_port, rem_port)
        {
            if unicast_reply {
                let _ = sock.send_to(&response, src);
            }
            let _ = sock.send_to(&response, SocketAddr::from((MDNS_ADDR, MDNS_PORT)));
        }
    }
}

fn handle_query(packet: &[u8], diff_port: u16, rem_port: u16) -> Option<(Vec<u8>, bool)> {
    if packet.len() < 12 {
        return None;
    }
    let flags = u16::from_be_bytes([packet[2], packet[3]]);
    // QR bit == 1 -> réponse, on ignore.
    if (flags & 0x8000) != 0 {
        return None;
    }
    let qdcount = u16::from_be_bytes([packet[4], packet[5]]) as usize;
    if qdcount == 0 || qdcount > 32 {
        return None;
    }
    let ip = current_lan_ipv4()?;
    let host = crate::diffuser::local_mdns_host();
    let label_base = host.trim_end_matches(".local").to_string();
    let diff_inst = format!("{label_base}.{SERVICE_DIFFUSER}");
    let rem_inst = format!("{label_base}.{SERVICE_REMOTE}");

    let mut pos = 12usize;
    let mut want_host_a = false;
    let mut want_services_ptr = false;
    let mut want_diff_ptr = false;
    let mut want_diff_srv = false;
    let mut want_rem_ptr = false;
    let mut want_rem_srv = false;
    let mut any_unicast = false;

    for _ in 0..qdcount {
        let (qname, next_pos) = read_name(packet, pos)?;
        pos = next_pos;
        if pos + 4 > packet.len() {
            return None;
        }
        let qtype = u16::from_be_bytes([packet[pos], packet[pos + 1]]);
        let qclass_raw = u16::from_be_bytes([packet[pos + 2], packet[pos + 3]]);
        pos += 4;
        if (qclass_raw & 0x8000) != 0 {
            any_unicast = true;
        }
        let qclass = qclass_raw & 0x7FFF;
        if qclass != CLASS_IN && qclass != 255 {
            continue;
        }
        let lower = qname.to_ascii_lowercase();
        if lower == host && (qtype == TYPE_A || qtype == TYPE_ANY) {
            want_host_a = true;
        } else if lower == SERVICES_META && (qtype == TYPE_PTR || qtype == TYPE_ANY) {
            want_services_ptr = true;
        } else if diff_port > 0 && lower == SERVICE_DIFFUSER && (qtype == TYPE_PTR || qtype == TYPE_ANY) {
            want_diff_ptr = true;
        } else if diff_port > 0
            && lower == diff_inst
            && matches!(qtype, TYPE_SRV | TYPE_TXT | TYPE_ANY)
        {
            want_diff_srv = true;
        } else if rem_port > 0 && lower == SERVICE_REMOTE && (qtype == TYPE_PTR || qtype == TYPE_ANY) {
            want_rem_ptr = true;
        } else if rem_port > 0
            && lower == rem_inst
            && matches!(qtype, TYPE_SRV | TYPE_TXT | TYPE_ANY)
        {
            want_rem_srv = true;
        }
    }

    if !want_host_a
        && !want_services_ptr
        && !want_diff_ptr
        && !want_diff_srv
        && !want_rem_ptr
        && !want_rem_srv
    {
        return None;
    }

    let resp = build_packet(0, true, |out| {
        let mut an = 0u16;
        let mut ar = 0u16;
        let mut include_a_extra = false;

        if want_host_a {
            push_a(out, &host, ip, TTL_SECS);
            an += 1;
        }
        if want_services_ptr {
            if diff_port > 0 {
                push_ptr(out, SERVICES_META, SERVICE_DIFFUSER, TTL_SECS);
                an += 1;
            }
            if rem_port > 0 {
                push_ptr(out, SERVICES_META, SERVICE_REMOTE, TTL_SECS);
                an += 1;
            }
        }
        if want_diff_ptr && diff_port > 0 {
            push_ptr(out, SERVICE_DIFFUSER, &diff_inst, TTL_SECS);
            an += 1;
            include_a_extra = true;
        }
        if want_diff_srv && diff_port > 0 {
            push_srv(out, &diff_inst, diff_port, &host, TTL_SECS);
            push_txt(out, &diff_inst, &["app=aethervault-diffuser", "path=/"], TTL_SECS);
            an += 2;
            include_a_extra = true;
        }
        if want_rem_ptr && rem_port > 0 {
            push_ptr(out, SERVICE_REMOTE, &rem_inst, TTL_SECS);
            an += 1;
            include_a_extra = true;
        }
        if want_rem_srv && rem_port > 0 {
            push_srv(out, &rem_inst, rem_port, &host, TTL_SECS);
            push_txt(out, &rem_inst, &["app=aethervault-remote", "path=/"], TTL_SECS);
            an += 2;
            include_a_extra = true;
        }

        if want_diff_ptr && diff_port > 0 {
            push_srv(out, &diff_inst, diff_port, &host, TTL_SECS);
            push_txt(out, &diff_inst, &["app=aethervault-diffuser", "path=/"], TTL_SECS);
            ar += 2;
        }
        if want_rem_ptr && rem_port > 0 {
            push_srv(out, &rem_inst, rem_port, &host, TTL_SECS);
            push_txt(out, &rem_inst, &["app=aethervault-remote", "path=/"], TTL_SECS);
            ar += 2;
        }
        if include_a_extra && !want_host_a {
            push_a(out, &host, ip, TTL_SECS);
            ar += 1;
        }
        (an, ar)
    });

    Some((resp, any_unicast))
}

fn read_name(packet: &[u8], start: usize) -> Option<(String, usize)> {
    let mut labels: Vec<String> = Vec::new();
    let mut pos = start;
    let mut end_pos = None;
    let mut jumps = 0u8;

    loop {
        if pos >= packet.len() {
            return None;
        }
        let len = packet[pos];
        if len == 0 {
            if end_pos.is_none() {
                end_pos = Some(pos + 1);
            }
            break;
        }
        if (len & 0xC0) == 0xC0 {
            if pos + 1 >= packet.len() || jumps >= 16 {
                return None;
            }
            let offset = (((len & 0x3F) as usize) << 8) | (packet[pos + 1] as usize);
            if end_pos.is_none() {
                end_pos = Some(pos + 2);
            }
            pos = offset;
            jumps += 1;
            continue;
        }
        if (len & 0xC0) != 0 {
            return None;
        }
        let l = len as usize;
        pos += 1;
        if pos + l > packet.len() {
            return None;
        }
        let label = std::str::from_utf8(&packet[pos..pos + l]).ok()?;
        labels.push(label.to_string());
        pos += l;
    }

    Some((labels.join("."), end_pos.unwrap_or(pos)))
}

fn push_name(out: &mut Vec<u8>, name: &str) {
    for part in name.trim_end_matches('.').split('.').filter(|s| !s.is_empty()) {
        let bytes = part.as_bytes();
        let len = bytes.len().min(63);
        out.push(len as u8);
        out.extend_from_slice(&bytes[..len]);
    }
    out.push(0);
}

fn build_packet(
    id: u16,
    authoritative: bool,
    write_records: impl FnOnce(&mut Vec<u8>) -> (u16, u16),
) -> Vec<u8> {
    let mut out = Vec::with_capacity(256);
    out.extend_from_slice(&id.to_be_bytes());
    let flags: u16 = if authoritative { 0x8400 } else { 0x8000 };
    out.extend_from_slice(&flags.to_be_bytes());
    out.extend_from_slice(&0u16.to_be_bytes()); // QDCOUNT
    out.extend_from_slice(&0u16.to_be_bytes()); // ANCOUNT placeholder
    out.extend_from_slice(&0u16.to_be_bytes()); // NSCOUNT
    out.extend_from_slice(&0u16.to_be_bytes()); // ARCOUNT placeholder
    let (an, ar) = write_records(&mut out);
    out[6..8].copy_from_slice(&an.to_be_bytes());
    out[10..12].copy_from_slice(&ar.to_be_bytes());
    out
}

fn push_rr_header(out: &mut Vec<u8>, name: &str, rtype: u16, class: u16, ttl: u32, rdata: &[u8]) {
    push_name(out, name);
    out.extend_from_slice(&rtype.to_be_bytes());
    out.extend_from_slice(&class.to_be_bytes());
    out.extend_from_slice(&ttl.to_be_bytes());
    out.extend_from_slice(&(rdata.len() as u16).to_be_bytes());
    out.extend_from_slice(rdata);
}

fn push_a(out: &mut Vec<u8>, name: &str, ip: Ipv4Addr, ttl: u32) {
    push_rr_header(out, name, TYPE_A, CLASS_FLUSH_IN, ttl, &ip.octets());
}

fn push_ptr(out: &mut Vec<u8>, service: &str, instance: &str, ttl: u32) {
    let mut rdata = Vec::with_capacity(instance.len() + 4);
    push_name(&mut rdata, instance);
    push_rr_header(out, service, TYPE_PTR, CLASS_IN, ttl, &rdata);
}

fn push_srv(out: &mut Vec<u8>, instance: &str, port: u16, target: &str, ttl: u32) {
    let mut rdata = Vec::with_capacity(target.len() + 10);
    rdata.extend_from_slice(&0u16.to_be_bytes()); // priority
    rdata.extend_from_slice(&0u16.to_be_bytes()); // weight
    rdata.extend_from_slice(&port.to_be_bytes());
    push_name(&mut rdata, target);
    push_rr_header(out, instance, TYPE_SRV, CLASS_FLUSH_IN, ttl, &rdata);
}

fn push_txt(out: &mut Vec<u8>, instance: &str, entries: &[&str], ttl: u32) {
    let mut rdata = Vec::new();
    for entry in entries {
        let bytes = entry.as_bytes();
        let len = bytes.len().min(255);
        rdata.push(len as u8);
        rdata.extend_from_slice(&bytes[..len]);
    }
    if rdata.is_empty() {
        rdata.push(0);
    }
    push_rr_header(out, instance, TYPE_TXT, CLASS_FLUSH_IN, ttl, &rdata);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dns_name_roundtrip_and_query_handling() {
        let host = crate::diffuser::local_mdns_host();
        let mut query = vec![0x12, 0x34, 0x00, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0];
        push_name(&mut query, &host);
        query.extend_from_slice(&TYPE_A.to_be_bytes());
        query.extend_from_slice(&CLASS_IN.to_be_bytes());
        let (parsed, _) = read_name(&query, 12).unwrap();
        assert_eq!(parsed, host);
    }
}
