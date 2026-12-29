/**
 * The schema.org types that say which business a site belongs to: Organization
 * and every type under it, from schema.org's own type tree (read 2026-12-28).
 * Left out are the four that name a project or a grant: Project,
 * ResearchProject, FundingAgency and FundingScheme.
 *
 * Only Organization, LocalBusiness, Corporation and ProfessionalService counted
 * until then, so a shop marked up as Restaurant, as Google's local business
 * guide asks for, was told that it names no business.
 *
 * `tools/agent-readiness/agent_readiness.py` has both lists of this file;
 * change them together.
 */
export const ENTITY_TYPES: ReadonlySet<string> = new Set(
  `
  AccountingService AdultEntertainment Airline AmusementPark AnimalShelter ArchiveOrganization
  ArtGallery Attorney Audiology AutoBodyShop AutoDealer AutoPartsStore AutoRental AutoRepair
  AutoWash AutomatedTeller AutomotiveBusiness Bakery BankOrCreditUnion BarOrPub BeautySalon
  BedAndBreakfast BikeStore BookStore BowlingAlley Brewery CafeOrCoffeeShop Campground Casino
  ChildCare ClothingStore CollegeOrUniversity ComedyClub CommunityHealth ComputerStore Consortium
  ConvenienceStore Cooperative Corporation CovidTestingFacility DanceGroup DaySpa Dentist
  DepartmentStore Dermatology DiagnosticLab DietNutrition Distillery DryCleaningOrLaundry
  EducationalOrganization Electrician ElectronicsStore ElementarySchool Emergency EmergencyService
  EmploymentAgency EntertainmentBusiness ExerciseGym FastFoodRestaurant FinancialService
  FireStation Florist FoodEstablishment FurnitureStore GardenStore GasStation GeneralContractor
  Geriatric GolfCourse GovernmentOffice GovernmentOrganization GroceryStore Gynecologic
  HVACBusiness HairSalon HardwareStore HealthAndBeautyBusiness HealthClub HighSchool HobbyShop
  HomeAndConstructionBusiness HomeGoodsStore Hospital Hostel Hotel HousePainter IceCreamShop
  IndividualPhysician InsuranceAgency InternetCafe JewelryStore LegalService Library LibrarySystem
  LiquorStore LocalBusiness Locksmith LodgingBusiness MedicalBusiness MedicalClinic
  MedicalOrganization MensClothingStore MiddleSchool Midwifery MobilePhoneStore Motel
  MotorcycleDealer MotorcycleRepair MovieRentalStore MovieTheater MovingCompany MusicGroup
  MusicStore NGO NailSalon NewsMediaOrganization NightClub Notary Nursing Obstetric
  OfficeEquipmentStore Oncologic OnlineBusiness OnlineMarketplace OnlineStore Ophthalmology
  Optician Optometric Organization Otolaryngologic OutletStore PawnShop Pediatric PerformingGroup
  PetStore Pharmacy Physician PhysiciansOffice Physiotherapy PlasticSurgery Plumber Podiatric
  PoliceStation PoliticalParty PostOffice Preschool PrimaryCare ProfessionalService Psychiatric
  PublicHealth PublicSwimmingPool RadioStation RealEstateAgent RecyclingCenter
  ResearchOrganization Resort Restaurant RoofingContractor School SearchRescueOrganization
  SelfStorage ShoeStore ShoppingCenter SkiResort SportingGoodsStore SportsActivityLocation
  SportsClub SportsOrganization SportsTeam StadiumOrArena Store TattooParlor TelevisionStation
  TennisComplex TheaterGroup TireShop TouristInformationCenter ToyStore TravelAgency
  VacationRental VeterinaryCare WholesaleStore Winery WorkersUnion
  `.trim().split(/\s+/),
);

/**
 * Properties whose value is usually somebody else: the school a consultant
 * went to, the band at an event and the place it plays, the brand of a
 * product, the restaurants in a guide. An organisation named only there does
 * not say whose site it is. One named as the publisher, the provider or the
 * employer does, and so does one under any property not in this list.
 */
export const SOMEONE_ELSE: ReadonlySet<string> = new Set(
  `
  affiliation alumniOf awayTeam brand byArtist competitor containedInPlace containsPlace funder
  hasCredential homeTeam itemListElement location manufacturer memberOf mentions performer review
  sponsor subjectOf
  `.trim().split(/\s+/),
);
