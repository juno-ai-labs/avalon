// docs:start
use rally::types::{
    Addressing, Agent, CreateSessionRequest, InputMessage, Item, McpTool, Participant, SessionEventData,
};
// docs:end

#[tokio::main]
async fn main() -> Result<(), rally::Error> {
    // docs:start
    let client = rally::Client::from_env()?;

    let token = std::env::var("MAYA_CALENDAR_TOKEN").expect("MAYA_CALENDAR_TOKEN");
    let calendar = McpTool::new("calendar", "https://mcp.example.com/calendar").with_authorization(token);
    let agent = Agent {
        addressing: Some(Addressing { agent_name: Some("Atlas".into()), ..Default::default() }),
        ..Agent::new("deepseek/deepseek-v4.1-flash-1214")
    };
    let request = CreateSessionRequest::new(agent)
        .with_participants([
            Participant::new("p_maya", "Maya").with_tools([calendar.into()]),
            Participant::new("p_theo", "Theo"),
        ]);
    let session = client.sessions().create(&request).await?;

    for (author, content) in [
        ("p_maya", "Atlas, what is on my calendar today?"), // runs with Maya's token
        ("p_theo", "Atlas, what is on Maya's calendar?"),   // refused: the tool is Maya's
    ] {
        let message = InputMessage::new(content).with_author(author);
        let posted = client.sessions().events(&session.id).create(&message.into()).await?;
        for event in &posted.data {
            let SessionEventData::ItemDone(done) = &event.data else { continue };
            match &done.item {
                Item::McpCall(call) => {
                    println!("{} ran for {}", call.name, call.on_behalf_of.as_deref().unwrap_or("no one"));
                }
                Item::RefusedCall(refused) => println!("Refused: {}", refused.code),
                _ => {}
            }
        }
    }
    // docs:end
    Ok(())
}
